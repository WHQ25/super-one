import { describe, expect, it, vi, beforeEach } from 'vitest'

const { mockReadFileSync, mockHomedir } = vi.hoisted(() => ({
  mockReadFileSync: vi.fn(),
  mockHomedir: vi.fn(() => '/mock-home'),
}))

vi.mock('fs', () => ({ readFileSync: mockReadFileSync }))
vi.mock('os', () => ({ homedir: mockHomedir }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
const BUILT_IN_QUALIFIED = new Set([
  'mcp__superone__read_manual',
  'mcp__superone__miniapp_dev_setup',
  'mcp__superone__miniapp_dev_pack',
  'mcp__superone__miniapp_dev_update_types',
  'mcp__superone__widget_show',
  'mcp__superone__session_rename',
  'mcp__superone__session_tag',
  'mcp__superone__config_read',
])
vi.mock('../mcp/superone-mcp-server', () => ({
  isToolPreapproved: vi.fn(() => false),
  isBuiltInSuperoneTool: vi.fn((name: string) => BUILT_IN_QUALIFIED.has(name)),
}))
const mockGateTerminalTabsCall = vi.fn()
vi.mock('../mcp/terminal-tabs-harness-gate', () => ({
  isTerminalTabsTool: (name: string) => name === 'mcp__superone__terminal_tabs',
  gateTerminalTabsCall: (...args: unknown[]) => mockGateTerminalTabsCall(...args),
}))
const mockGateAutomationCall = vi.fn()
vi.mock('../mcp/automation-harness-gate', () => ({
  isAutomationTool: (name: string) =>
    name === 'mcp__superone__automation_apply' || name === 'mcp__superone__automation_delete',
  gateAutomationCall: (...args: unknown[]) => mockGateAutomationCall(...args),
}))

import {
  respondToPermission,
  respondToQuestion,
  dismissQuestion,
  respondToPlanApproval,
  rejectAllPending,
  createCanUseTool,
  createOnElicitation,
  type PendingElicitation,
  type PendingPermission,
  type PendingQuestion,
  type PendingPlanApproval,
} from './claude-permissions'
import type { AgentEvent } from '@superone/shared/agent-types'
import { phoneEventPath } from '../remote/test-phone-topics'
import type { Session } from '../session/types'

function makeSignal(aborted = false): AbortSignal {
  return aborted ? AbortSignal.abort() : new AbortController().signal
}

describe('mobile attention from Claude prompts', () => {
  const cases = ['Read', 'AskUserQuestion', 'ExitPlanMode', 'elicitation'] as const

  function setup() {
    const permissions = new Map<string, PendingPermission>()
    const questions = new Map<string, PendingQuestion>()
    const plans = new Map<string, PendingPlanApproval>()
    const elicitations = new Map<string, PendingElicitation>()
    const sent: AgentEvent[] = []
    const broadcasts: Promise<void>[] = []
    const session = {
      id: 'background', owner: { kind: 'local' }, subscribers: new Set(),
      snapshot: { id: 'background', projectPath: '/project', harnessId: 'claude', status: 'streaming', messages: [] },
      activityStatus: () => 'streaming',
      realtimeActive: false,
      getPendingInteractions: () => [
        ...permissions.values(), ...questions.values(), ...plans.values(), ...elicitations.values(),
      ].map(entry => entry.event),
    } as unknown as Session
    const path = phoneEventPath(() => session, { onEvents: events => { sent.push(...events) } })
    const emit = (event: AgentEvent) => {
      path.publish({ ...event, sessionId: session.id })
      broadcasts.push(Promise.resolve())
    }
    const { canUseTool } = createCanUseTool(permissions, questions, plans, emit)
    const onElicitation = createOnElicitation(elicitations, emit)
    const open = (kind: typeof cases[number], aborted = false) => kind === 'elicitation'
      ? onElicitation({ mode: 'form', serverName: 'server', message: 'Choose environment', requestedSchema: { type: 'object', properties: {} } }, { signal: makeSignal(aborted) })
      : canUseTool(kind, kind === 'AskUserQuestion' ? { questions: [{ question: 'Choose environment' }] } : {}, { toolUseID: 'tool', signal: makeSignal(aborted) })
    const cancel = () => rejectAllPending(permissions, questions, plans, elicitations)
    return { sent, broadcasts, session, open, cancel, emit }
  }

  it.each(cases)('broadcasts pending %s before the user opens the session and clears it on resolution', async (kind) => {
    const flow = setup()
    const waiting = flow.open(kind)
    await Promise.all(flow.broadcasts)
    const pending = flow.sent[0]
    flow.cancel()
    await waiting
    expect(pending).toMatchObject({ type: 'session_activity', activity: {
      sessionId: 'background', pendingCount: 1,
      pendingReason: { en: expect.any(String), zh: expect.any(String) },
    } })
    flow.emit({ type: 'interaction_resolved', interactionType: kind === 'AskUserQuestion' ? 'question' : kind === 'ExitPlanMode' ? 'plan_approval' : 'permission', requestId: 'resolved' })
    await Promise.all(flow.broadcasts)
    expect(flow.sent.at(-1)).toMatchObject({ type: 'session_activity', activity: {
      pendingCount: 0, pendingReason: { en: null, zh: null },
    } })
  })

  it.each(cases)('does not publish an unanswerable %s after cancellation', async (kind) => {
    const flow = setup()
    await flow.open(kind, true)
    await Promise.all(flow.broadcasts)
    expect(flow.session.getPendingInteractions()).toEqual([])
    expect(flow.sent).toEqual([])
  })
})

describe('respondToPermission', () => {
  it('should resolve pending permission with correct args', () => {
    const map = new Map<string, PendingPermission>()
    const resolve = vi.fn()
    map.set('req1', { resolve, toolUseID: 'tu1' })

    expect(respondToPermission(map, 'req1', true, true, 'reason', [0, 2])).toBe(true)

    expect(resolve).toHaveBeenCalledWith({ allow: true, alwaysAllow: true, reason: 'reason', selectedSuggestions: [0, 2] })
  })

  it('should remove from map after resolving', () => {
    const map = new Map<string, PendingPermission>()
    map.set('req1', { resolve: vi.fn(), toolUseID: 'tu1' })

    respondToPermission(map, 'req1', false)

    expect(map.has('req1')).toBe(false)
  })

  it('should no-op for unknown requestId', () => {
    const map = new Map<string, PendingPermission>()
    expect(respondToPermission(map, 'unknown', true)).toBe(false)
  })
})

describe('respondToQuestion', () => {
  it('should resolve pending question with answers and annotations', () => {
    const map = new Map<string, PendingQuestion>()
    const resolve = vi.fn()
    map.set('q1', { resolve })

    const answers = { 'What?': 'Yes' }
    const annotations = { 'What?': { preview: 'preview-data' } }
    respondToQuestion(map, 'q1', answers, annotations)

    expect(resolve).toHaveBeenCalledWith({ answers, annotations })
    expect(map.has('q1')).toBe(false)
  })
})

describe('dismissQuestion', () => {
  it('should resolve pending question with null', () => {
    const map = new Map<string, PendingQuestion>()
    const resolve = vi.fn()
    map.set('q1', { resolve })

    dismissQuestion(map, 'q1')

    expect(resolve).toHaveBeenCalledWith(null)
    expect(map.has('q1')).toBe(false)
  })
})

describe('respondToPlanApproval', () => {
  it('should resolve pending approval with approved and feedback', () => {
    const map = new Map<string, PendingPlanApproval>()
    const resolve = vi.fn()
    map.set('p1', { resolve })

    respondToPlanApproval(map, 'p1', true, 'looks good')

    expect(resolve).toHaveBeenCalledWith({ approved: true, feedback: 'looks good' })
    expect(map.has('p1')).toBe(false)
  })
})

describe('rejectAllPending', () => {
  it('should reject all permissions with allow:false', () => {
    const perms = new Map<string, PendingPermission>()
    const r1 = vi.fn(), r2 = vi.fn()
    perms.set('a', { resolve: r1, toolUseID: 'tu1' })
    perms.set('b', { resolve: r2, toolUseID: 'tu2' })

    rejectAllPending(perms)

    expect(r1).toHaveBeenCalledWith({ allow: false })
    expect(r2).toHaveBeenCalledWith({ allow: false })
    expect(perms.size).toBe(0)
  })

  it('should dismiss all questions with null', () => {
    const perms = new Map<string, PendingPermission>()
    const questions = new Map<string, PendingQuestion>()
    const resolve = vi.fn()
    questions.set('q1', { resolve })

    rejectAllPending(perms, questions)

    expect(resolve).toHaveBeenCalledWith(null)
    expect(questions.size).toBe(0)
  })

  it('should reject all plan approvals with approved:false', () => {
    const perms = new Map<string, PendingPermission>()
    const plans = new Map<string, PendingPlanApproval>()
    const resolve = vi.fn()
    plans.set('p1', { resolve })

    rejectAllPending(perms, undefined, plans)

    expect(resolve).toHaveBeenCalledWith({ approved: false })
    expect(plans.size).toBe(0)
  })

  it('should work when optional maps are undefined', () => {
    const perms = new Map<string, PendingPermission>()
    expect(() => rejectAllPending(perms, undefined, undefined)).not.toThrow()
  })
})

describe('createCanUseTool', () => {
  let perms: Map<string, PendingPermission>
  let questions: Map<string, PendingQuestion>
  let plans: Map<string, PendingPlanApproval>
  let events: AgentEvent[]
  let emit: (event: AgentEvent) => void

  beforeEach(() => {
    perms = new Map()
    questions = new Map()
    plans = new Map()
    events = []
    emit = (e) => events.push(e)
    mockReadFileSync.mockReset()
    mockHomedir.mockReturnValue('/mock-home')
  })

  function makeContext(overrides: Partial<Parameters<ReturnType<typeof createCanUseTool>['canUseTool']>[2]> = {}) {
    return {
      toolUseID: 'tu-1',
      signal: makeSignal(),
      ...overrides,
    }
  }

  it('routes terminal_tabs through the host terminal gate instead of the generic prompt', async () => {
    mockGateTerminalTabsCall.mockReset()
    mockGateTerminalTabsCall.mockResolvedValueOnce({ status: 'allowed' })
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit, undefined, undefined, () => 'sess-1')
    const input = { action: 'run', command: 'bun run dev' }
    const ctx = makeContext({ defaultToNo: true, decisionReason: 'classifier flagged it' })
    const allowed = await canUseTool('mcp__superone__terminal_tabs', input, ctx)
    expect(allowed).toMatchObject({ behavior: 'allow', updatedInput: input })
    expect(mockGateTerminalTabsCall).toHaveBeenCalledWith('sess-1', input, {
      signal: ctx.signal,
      defaultToNo: true,
      decisionReason: 'classifier flagged it',
    })
    // The gate raised its own host prompt; canUseTool must not add a generic one.
    expect(events).toHaveLength(0)
    expect(perms.size).toBe(0)

    mockGateTerminalTabsCall.mockResolvedValueOnce({ status: 'rejected', reason: 'not now' })
    const denied = await canUseTool('mcp__superone__terminal_tabs', input, makeContext())
    expect(denied).toMatchObject({ behavior: 'deny', message: '[denied] not now' })
  })

  it('routes automation_apply and automation_delete through the automation gate instead of the generic prompt', async () => {
    mockGateAutomationCall.mockReset()
    mockGateAutomationCall.mockResolvedValueOnce({ status: 'allowed' })
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit, undefined, undefined, () => 'sess-1')
    const input = { action: 'create', name: 'Daily', prompt: 'Run', schedule: { type: 'recurring', cron: '0 9 * * *' } }
    const ctx = makeContext({ defaultToNo: true, decisionReason: 'classifier flagged it' })
    const allowed = await canUseTool('mcp__superone__automation_apply', input, ctx)
    expect(allowed).toMatchObject({ behavior: 'allow', updatedInput: input })
    expect(mockGateAutomationCall).toHaveBeenCalledWith('sess-1', 'mcp__superone__automation_apply', input, {
      signal: ctx.signal,
      defaultToNo: true,
      decisionReason: 'classifier flagged it',
    })
    expect(events).toHaveLength(0)
    expect(perms.size).toBe(0)

    mockGateAutomationCall.mockResolvedValueOnce({ status: 'rejected', reason: 'user declined' })
    const denied = await canUseTool('mcp__superone__automation_delete', { ids: ['a1'] }, makeContext())
    expect(denied).toMatchObject({ behavior: 'deny', message: '[denied] user declined' })
  })

  it('should auto-approve mcp__superone__widget_show without permission prompt', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)
    const result = await canUseTool('mcp__superone__widget_show', { title: 'test' }, makeContext())
    expect(result.behavior).toBe('allow')
    expect(events).toHaveLength(0)
    expect(perms.size).toBe(0)
  })

  it('should auto-approve mcp__superone__read_manual without permission prompt', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)
    const result = await canUseTool('mcp__superone__read_manual', { domain: 'miniapp', topic: 'overview' }, makeContext())
    expect(result.behavior).toBe('allow')
    expect(result.updatedInput).toEqual({ domain: 'miniapp', topic: 'overview' })
    expect(events).toHaveLength(0)
    expect(perms.size).toBe(0)
  })

  it('should auto-approve preapproved miniapp tools without permission prompt', async () => {
    const { isToolPreapproved } = await import('../mcp/superone-mcp-server')
    vi.mocked(isToolPreapproved).mockImplementation((name: string, input: Record<string, unknown> = {}) => {
      if (name === 'mcp__superone__miniapp_call' && input.appId === 'hello' && input.tool === 'render_data') return true
      if (name === 'mcp__superone__hello__render_data') return true
      return false
    })
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)
    const result = await canUseTool(
      'mcp__superone__miniapp_call',
      { appId: 'hello', tool: 'render_data', input: { data: [] } },
      makeContext(),
    )
    expect(result.behavior).toBe('allow')
    expect(events).toHaveLength(0)
    expect(perms.size).toBe(0)
  })

  it('should not auto-approve non-preapproved miniapp tools', async () => {
    const { isToolPreapproved } = await import('../mcp/superone-mcp-server')
    vi.mocked(isToolPreapproved).mockReturnValue(false)
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)
    const promise = canUseTool(
      'mcp__superone__miniapp_call',
      { appId: 'hello', tool: 'render_data', input: { data: [] } },
      makeContext(),
    )
    expect(events).toHaveLength(1)
    expect(events[0].type).toBe('permission_request')
    const [id] = [...perms.keys()]
    respondToPermission(perms, id, true)
    await promise
  })

  it('offers allow-once only for a call auto mode could not check', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)
    const suggestions = [{ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'session' }] as never
    const promise = canUseTool('Bash', { command: 'ls' }, makeContext({ suggestions, autoModeUnchecked: true }))
    expect(events[0]).toMatchObject({ type: 'permission_request', request: { allowAlwaysAllow: false, suggestions: undefined } })
    respondToPermission(perms, [...perms.keys()][0], true, true)
    const result = await promise
    expect(result).toMatchObject({ behavior: 'allow', decisionClassification: 'user_temporary' })
    expect('updatedPermissions' in result && result.updatedPermissions).toBeUndefined()
  })

  it('classifies who decided each permission answer', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)
    const suggestions = [{ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'session' }] as never
    expect(await canUseTool('mcp__superone__widget_show', {}, makeContext())).toMatchObject({ decisionClassification: 'config' })

    const always = canUseTool('Bash', { command: 'ls' }, makeContext({ suggestions }))
    respondToPermission(perms, [...perms.keys()][0], true, true)
    expect(await always).toMatchObject({ behavior: 'allow', decisionClassification: 'user_permanent' })

    const denied = canUseTool('Bash', { command: 'ls' }, makeContext({ toolUseID: 'tu-2' }))
    respondToPermission(perms, [...perms.keys()].at(-1)!, false)
    expect(await denied).toMatchObject({ behavior: 'deny', decisionClassification: 'user_reject' })
  })

  it('should auto-approve all built-in superone tools (system tools, not user code)', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)
    for (const tool of [
      'mcp__superone__miniapp_dev_setup',
      'mcp__superone__miniapp_dev_pack',
      'mcp__superone__miniapp_dev_update_types',
    ]) {
      const result = await canUseTool(tool, {}, makeContext())
      expect(result.behavior).toBe('allow')
    }
    expect(events).toHaveLength(0)
    expect(perms.size).toBe(0)
  })

  it('should emit permission_request with correct shape', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)
    const input = { file_path: '/tmp/test.txt' }
    const suggestions = [{ type: 'bash' as const, tool: 'Bash', on: 'command', rule: 'echo *' }]

    const promise = canUseTool('Write', input, makeContext({ suggestions }))

    const [entry] = [...perms.entries()]
    respondToPermission(perms, entry[0], true)
    await promise

    expect(events).toHaveLength(1)
    const event = events[0] as Extract<AgentEvent, { type: 'permission_request' }>
    expect(event.type).toBe('permission_request')
    expect(event.request.toolName).toBe('Write')
    expect(event.request.input).toEqual(input)
    expect(event.request.allowAlwaysAllow).toBe(true)
    expect(event.request.defaultToNo).toBeUndefined()
    expect(event.request.suggestions).toEqual(suggestions)
  })

  it('honours the SDK defaultToNo / suppressAlwaysAllowRule prompt hints', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)
    const suggestions = [{ type: 'bash' as const, tool: 'Bash', on: 'command', rule: 'rm *' }]

    const promise = canUseTool(
      'Bash',
      { command: 'rm -rf build' },
      makeContext({ suggestions, defaultToNo: true, suppressAlwaysAllowRule: true }),
    )
    const [id] = [...perms.keys()]
    respondToPermission(perms, id, false)
    await promise

    const event = events[0] as Extract<AgentEvent, { type: 'permission_request' }>
    // Suggestions are still forwarded for display, but the persistent rule is withheld.
    expect(event.request.suggestions).toEqual(suggestions)
    expect(event.request.allowAlwaysAllow).toBe(false)
    expect(event.request.defaultToNo).toBe(true)
  })

  it('should return allow when user allows', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)

    const promise = canUseTool('Read', { path: '/a' }, makeContext())

    const [id] = [...perms.keys()]
    respondToPermission(perms, id, true)

    const result = await promise
    expect(result.behavior).toBe('allow')
  })

  it('should return deny with message when user denies', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)

    const promise = canUseTool('Bash', { command: 'rm -rf /' }, makeContext())

    const [id] = [...perms.keys()]
    respondToPermission(perms, id, false, undefined, 'too dangerous')

    const result = await promise
    expect(result.behavior).toBe('deny')
    expect(result.message).toBe('[denied] too dangerous')
  })

  it('should handle alwaysAllow with all suggestions as updatedPermissions', async () => {
    const suggestions = [
      { type: 'bash' as const, tool: 'Bash', on: 'command', rule: 'echo *' },
      { type: 'bash' as const, tool: 'Bash', on: 'command', rule: 'ls *' },
    ]
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)

    const promise = canUseTool('Bash', { command: 'echo hi' }, makeContext({ suggestions }))

    const [id] = [...perms.keys()]
    respondToPermission(perms, id, true, true)

    const result = await promise
    expect(result.behavior).toBe('allow')
    expect(result.updatedPermissions).toEqual(suggestions)
  })

  it('should handle selectedSuggestions filtering', async () => {
    const suggestions = [
      { type: 'bash' as const, tool: 'Bash', on: 'command', rule: 'echo *' },
      { type: 'bash' as const, tool: 'Bash', on: 'command', rule: 'ls *' },
      { type: 'bash' as const, tool: 'Bash', on: 'command', rule: 'cat *' },
    ]
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)

    const promise = canUseTool('Bash', { command: 'echo hi' }, makeContext({ suggestions }))

    const [id] = [...perms.keys()]
    respondToPermission(perms, id, true, false, undefined, [0, 2])

    const result = await promise
    expect(result.behavior).toBe('allow')
    expect(result.updatedPermissions).toEqual([suggestions[0], suggestions[2]])
  })

  it('invokes onPermissionModeApplied when a selected setMode suggestion changes the session mode', async () => {
    const suggestions = [
      { type: 'addRules' as const, rules: [], destination: 'session' as const },
      { type: 'setMode' as const, mode: 'acceptEdits' as const, destination: 'session' as const },
    ]
    const appliedModes: string[] = []
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit, (m) => appliedModes.push(m))

    const promise = canUseTool('Edit', { file_path: '/tmp/a.txt' }, makeContext({ suggestions }))
    const [id] = [...perms.keys()]
    respondToPermission(perms, id, true, false, undefined, [1])

    const result = await promise
    expect(result.behavior).toBe('allow')
    expect(result.updatedPermissions).toEqual([suggestions[1]])
    expect(appliedModes).toEqual(['acceptEdits'])
  })

  it('does not invoke onPermissionModeApplied when no setMode suggestion is selected', async () => {
    const suggestions = [
      { type: 'addRules' as const, rules: [], destination: 'session' as const },
      { type: 'setMode' as const, mode: 'acceptEdits' as const, destination: 'session' as const },
    ]
    const appliedModes: string[] = []
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit, (m) => appliedModes.push(m))

    const promise = canUseTool('Edit', { file_path: '/tmp/a.txt' }, makeContext({ suggestions }))
    const [id] = [...perms.keys()]
    respondToPermission(perms, id, true, false, undefined, [0])

    await promise
    expect(appliedModes).toEqual([])
  })

  it('invokes onPermissionModeApplied when alwaysAllow batches in a setMode suggestion', async () => {
    const suggestions = [
      { type: 'setMode' as const, mode: 'bypassPermissions' as const, destination: 'session' as const },
    ]
    const appliedModes: string[] = []
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit, (m) => appliedModes.push(m))

    const promise = canUseTool('Edit', { file_path: '/tmp/a.txt' }, makeContext({ suggestions }))
    const [id] = [...perms.keys()]
    respondToPermission(perms, id, true, true)

    await promise
    expect(appliedModes).toEqual(['bypassPermissions'])
  })

  it('should deny immediately when signal is aborted', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)

    const result = await canUseTool('Read', { path: '/a' }, makeContext({ signal: makeSignal(true) }))

    expect(result.behavior).toBe('deny')
    expect(perms.size).toBe(0)
  })

  it('should route AskUserQuestion to question flow', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)
    const questionList = [{ question: 'Pick one', options: [{ label: 'A' }, { label: 'B', preview: 'preview-B' }] }]

    const promise = canUseTool('AskUserQuestion', { questions: questionList }, makeContext())

    expect(events).toHaveLength(1)
    expect(events[0].type).toBe('ask_user_question')

    const [id] = [...questions.keys()]
    respondToQuestion(questions, id, { 'Pick one': 'B' })

    const result = await promise
    expect(result.behavior).toBe('allow')
    expect(result.updatedInput).toEqual({
      questions: questionList,
      answers: { 'Pick one': 'B' },
      annotations: { 'Pick one': { preview: 'preview-B' } },
      previewFormat: 'markdown',
    })
  })

  it('re-emits the tool_use block with answers so the tool card can render the preview', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit, undefined, () => 'msg-1')
    const questionList = [{ question: 'Pick one', options: [{ label: 'A' }, { label: 'B', preview: '<b>B</b>' }] }]

    const promise = canUseTool('AskUserQuestion', { questions: questionList }, makeContext())
    const [id] = [...questions.keys()]
    respondToQuestion(questions, id, { 'Pick one': 'B' })
    await promise

    const delta = events.find((e) => e.type === 'content_delta')
    expect(delta).toBeDefined()
    expect(delta).toMatchObject({ messageId: 'msg-1', delta: { type: 'tool_use', toolName: 'AskUserQuestion' } })
    // parentToolUseId must stay absent so the merge keeps a sub-agent block homed.
    expect('parentToolUseId' in (delta as { delta: object }).delta).toBe(false)
    expect(JSON.parse((delta as { delta: { input: string } }).delta.input)).toEqual({
      questions: questionList,
      answers: { 'Pick one': 'B' },
      annotations: { 'Pick one': { preview: '<b>B</b>' } },
      previewFormat: 'markdown',
    })
  })

  it('captures the last-selected option preview for a multiSelect question', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)
    const questionList = [{
      question: 'Pick some',
      multiSelect: true,
      options: [
        { label: 'A', preview: 'preview-A' },
        { label: 'B', preview: 'preview-B' },
      ],
    }]

    const promise = canUseTool('AskUserQuestion', { questions: questionList }, makeContext())

    const [id] = [...questions.keys()]
    respondToQuestion(questions, id, { 'Pick some': 'A, B' })

    const result = await promise
    expect(result.behavior).toBe('allow')
    expect(result.updatedInput).toEqual({
      questions: questionList,
      answers: { 'Pick some': 'A, B' },
      annotations: { 'Pick some': { preview: 'preview-B' } },
      previewFormat: 'markdown',
    })
  })

  it('should route ExitPlanMode to plan approval flow', async () => {
    mockReadFileSync.mockReturnValue('# Plan content')
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)

    const promise = canUseTool('ExitPlanMode', { planFilePath: '/mock-home/.claude/plans/test.md' }, makeContext())

    expect(events).toHaveLength(1)
    expect(events[0].type).toBe('plan_approval')

    const [id] = [...plans.keys()]
    respondToPlanApproval(plans, id, true)

    const result = await promise
    expect(result.behavior).toBe('allow')
  })

  it('should deny ExitPlanMode when user rejects the plan', async () => {
    mockReadFileSync.mockReturnValue('# Plan content')
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)

    const promise = canUseTool('ExitPlanMode', { planFilePath: '/mock-home/.claude/plans/test.md' }, makeContext())

    const [id] = [...plans.keys()]
    respondToPlanApproval(plans, id, false, 'needs changes')

    const result = await promise
    expect(result.behavior).toBe('deny')
    expect(result.message).toBe('needs changes')
  })

  it('should track Write/Edit to plan files via trackPlanFile', async () => {
    mockReadFileSync.mockReturnValue('# Tracked plan')
    const { canUseTool, trackPlanFile } = createCanUseTool(perms, questions, plans, emit)

    trackPlanFile('/mock-home/.claude/plans/my-plan.md')

    const promise = canUseTool('ExitPlanMode', {}, makeContext())

    const planEvent = events[0] as Extract<AgentEvent, { type: 'plan_approval' }>
    expect(planEvent.request.planContent).toBe('# Tracked plan')
    expect(planEvent.request.planFilePath).toBe('/mock-home/.claude/plans/my-plan.md')

    const [id] = [...plans.keys()]
    respondToPlanApproval(plans, id, true)
    await promise
  })

  it('should store event data on pending permission entry', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)

    const promise = canUseTool('Read', { path: '/a' }, makeContext())

    expect(perms.size).toBe(1)
    const [entry] = [...perms.values()]
    expect(entry.event).toBeDefined()
    expect(entry.event.type).toBe('permission_request')

    const [id] = [...perms.keys()]
    respondToPermission(perms, id, true)
    await promise
  })

  it('should store event data on pending question entry', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)
    const questionList = [{ question: 'Pick one' }]

    const promise = canUseTool('AskUserQuestion', { questions: questionList }, makeContext())

    expect(questions.size).toBe(1)
    const [entry] = [...questions.values()]
    expect(entry.event).toBeDefined()
    expect(entry.event.type).toBe('ask_user_question')

    const [id] = [...questions.keys()]
    respondToQuestion(questions, id, { 'Pick one': 'A' })
    await promise
  })

  it('should store event data on pending plan approval entry', async () => {
    mockReadFileSync.mockReturnValue('# Plan')
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)

    const promise = canUseTool('ExitPlanMode', { planFilePath: '/mock-home/.claude/plans/test.md' }, makeContext())

    expect(plans.size).toBe(1)
    const [entry] = [...plans.values()]
    expect(entry.event).toBeDefined()
    expect(entry.event.type).toBe('plan_approval')

    const [id] = [...plans.keys()]
    respondToPlanApproval(plans, id, true)
    await promise
  })

  it('denies mcp__superone__session_tag when invoked from a subagent (agentID present)', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)

    const result = await canUseTool(
      'mcp__superone__session_tag',
      { add: ['oauth'] },
      makeContext({ agentID: 'agent-task-1' }),
    )

    expect(result.behavior).toBe('deny')
    if (result.behavior === 'deny') {
      expect(result.message).toMatch(/subagent/i)
      expect(result.message).toMatch(/main thread/i)
    }
    expect(events).toHaveLength(0)
    expect(perms.size).toBe(0)
  })

  it('denies mcp__superone__session_rename when invoked from a subagent (agentID present)', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)

    const result = await canUseTool(
      'mcp__superone__session_rename',
      { title: 'Hijack from a worker' },
      makeContext({ agentID: 'agent-task-1' }),
    )

    expect(result.behavior).toBe('deny')
    if (result.behavior === 'deny') {
      expect(result.message).toMatch(/subagent/i)
      expect(result.message).toMatch(/main thread/i)
    }
    expect(events).toHaveLength(0)
    expect(perms.size).toBe(0)
  })

  it('allows mcp__superone__session_rename from the main thread (no agentID)', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)

    const result = await canUseTool(
      'mcp__superone__session_rename',
      { title: 'Refactor permission gate' },
      makeContext(),
    )

    expect(result.behavior).toBe('allow')
    expect(events).toHaveLength(0)
    expect(perms.size).toBe(0)
  })

  it('follows main-thread rules for a subagent tool request — emits permission_request, never auto-denies on agentID alone', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)

    const promise = canUseTool('Bash', { command: 'ls' }, makeContext({ agentID: 'agent-task-7' }))

    expect(events).toHaveLength(1)
    expect(events[0].type).toBe('permission_request')
    const [id] = [...perms.keys()]
    respondToPermission(perms, id, true)
    const result = await promise
    expect(result.behavior).toBe('allow')
  })

  it('auto-approves a built-in superone tool from a subagent (same main-thread rule)', async () => {
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)

    const result = await canUseTool(
      'mcp__superone__miniapp_dev_setup',
      {},
      makeContext({ agentID: 'agent-task-8' }),
    )

    expect(result.behavior).toBe('allow')
    expect(events).toHaveLength(0)
    expect(perms.size).toBe(0)
  })

  it('should auto-track plan files from Write tool input', async () => {
    mockReadFileSync.mockReturnValue('# Auto-tracked')
    const { canUseTool } = createCanUseTool(perms, questions, plans, emit)

    const writePromise = canUseTool(
      'Write',
      { file_path: '/mock-home/.claude/plans/auto.md' },
      makeContext()
    )
    const [writeId] = [...perms.keys()]
    respondToPermission(perms, writeId, true)
    await writePromise

    const exitPromise = canUseTool('ExitPlanMode', {}, makeContext())
    const planEvent = events.find((e) => e.type === 'plan_approval') as Extract<AgentEvent, { type: 'plan_approval' }>
    expect(planEvent.request.planFilePath).toBe('/mock-home/.claude/plans/auto.md')

    const [planId] = [...plans.keys()]
    respondToPlanApproval(plans, planId, true)
    await exitPromise
  })
})
