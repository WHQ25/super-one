import type { AskUserQuestionRequest, ChatMessage, PermissionRequest, PlanApprovalRequest } from '@superone/shared/agent-types'
import {
  countBotAttention,
  environmentMark,
  getPendingReason,
  inputProjectPathKey,
  isLiveSession,
  projectFolderMark,
  sessionNeedsUserInput,
  sessionPendingReason,
  getSessionTitle,
  resolveSessionTitle,
  withLiveSessionBrand,
  DEFAULT_SESSION_TITLE,
  type PendingReasonT,
} from './session-state-utils'

/** English templates mirroring sidebar.pending — keeps pure-unit tests free of i18n init. */
const EN: Record<string, string> = {
  'sidebar.pending.allowTool': 'Allow {{tool}}?',
  'sidebar.pending.allowApp': 'Allow {{app}}?',
  'sidebar.pending.allowComputerUse': 'Allow computer use?',
  'sidebar.pending.approveVideoGen': 'Approve video generation?',
  'sidebar.pending.confirmNamed': 'Confirm {{name}}?',
  'sidebar.pending.confirmSettings': 'Confirm {{count}} settings?',
  'sidebar.pending.confirmConfig': 'Confirm config change?',
  'sidebar.pending.waitingInput': 'Waiting for input',
  'sidebar.pending.reviewPlan': 'Review plan',
  'sidebar.pending.collabFallback': 'Approve agent launch?',
  'sidebar.pending.collabOne': 'Launch {{name}}?',
  'sidebar.pending.collabOneWithRole': 'Launch {{name}} · {{role}}?',
  'sidebar.pending.collabTwo': 'Launch {{a}} + {{b}}?',
  'sidebar.pending.collabMany': 'Launch {{count}} agents?',
  'sidebar.pending.agentLaunch': 'agent launch',
  'sidebar.pending.toolFallback': 'tool',
}

const ZH: Record<string, string> = {
  'sidebar.pending.allowTool': '允许 {{tool}}？',
  'sidebar.pending.allowApp': '允许 {{app}}？',
  'sidebar.pending.allowComputerUse': '允许 Computer Use？',
  'sidebar.pending.approveVideoGen': '批准视频生成？',
  'sidebar.pending.confirmNamed': '确认 {{name}}？',
  'sidebar.pending.confirmSettings': '确认 {{count}} 项设置？',
  'sidebar.pending.confirmConfig': '确认配置更改？',
  'sidebar.pending.waitingInput': '等待输入',
  'sidebar.pending.reviewPlan': '审核计划',
  'sidebar.pending.collabFallback': '批准启动 Agent？',
  'sidebar.pending.collabOne': '启动 {{name}}？',
  'sidebar.pending.collabOneWithRole': '启动 {{name}} · {{role}}？',
  'sidebar.pending.collabTwo': '启动 {{a}} + {{b}}？',
  'sidebar.pending.collabMany': '启动 {{count}} 个 Agent？',
  'sidebar.pending.agentLaunch': 'Agent 启动',
  'sidebar.pending.toolFallback': '工具',
}

function makeT(table: Record<string, string>): PendingReasonT {
  return (key, options) => {
    let out = table[key] ?? key
    if (options) {
      for (const [k, v] of Object.entries(options)) {
        out = out.replaceAll(`{{${k}}}`, String(v))
      }
    }
    return out
  }
}

const tEn = makeT(EN)
const tZh = makeT(ZH)

describe('getPendingReason', () => {
  it('should return permission reason when permissions are pending', () => {
    const perms: PermissionRequest[] = [
      { requestId: '1', toolName: 'Write', input: {}, allowAlwaysAllow: true },
    ]
    expect(getPendingReason(perms, null, null, tEn)).toBe('Allow Write?')
  })

  it('should return first permission toolName when multiple are pending', () => {
    const perms: PermissionRequest[] = [
      { requestId: '1', toolName: 'Write', input: {}, allowAlwaysAllow: true },
      { requestId: '2', toolName: 'Bash', input: {}, allowAlwaysAllow: false },
    ]
    expect(getPendingReason(perms, null, null, tEn)).toBe('Allow Write?')
  })

  it('should return question reason when ask_user_question is pending', () => {
    const question: AskUserQuestionRequest = {
      requestId: '1',
      questions: [{ question: 'Which file?', header: '', options: [], multiSelect: false }],
    }
    expect(getPendingReason(undefined, question, null, tEn)).toBe('Which file?')
  })

  it('should return fallback when question has no text', () => {
    const question: AskUserQuestionRequest = {
      requestId: '1',
      questions: [{ header: '', options: [], multiSelect: false } as unknown as AskUserQuestionRequest['questions'][number]],
    }
    expect(getPendingReason(undefined, question, null, tEn)).toBe('Waiting for input')
  })

  it('should return plan approval reason when plan_approval is pending', () => {
    const plan: PlanApprovalRequest = {
      requestId: '1',
      planContent: 'do stuff',
      planFilePath: '/tmp/plan.md',
      allowedPrompts: [],
    }
    expect(getPendingReason(undefined, null, plan, tEn)).toBe('Review plan')
  })

  it('should prioritize permissions over question and plan', () => {
    const perms: PermissionRequest[] = [
      { requestId: '1', toolName: 'Read', input: {}, allowAlwaysAllow: true },
    ]
    const question: AskUserQuestionRequest = {
      requestId: '2',
      questions: [{ question: 'What?', header: '', options: [], multiSelect: false }],
    }
    const plan: PlanApprovalRequest = {
      requestId: '3',
      planContent: 'plan',
      planFilePath: '/tmp/plan.md',
      allowedPrompts: [],
    }
    expect(getPendingReason(perms, question, plan, tEn)).toBe('Allow Read?')
  })

  it('should return null when nothing is pending', () => {
    expect(getPendingReason(undefined, null, null, tEn)).toBeNull()
  })

  it('should return null for empty permissions array', () => {
    expect(getPendingReason([], null, null, tEn)).toBeNull()
  })

  it('summarizes session_agents_confirm with a single named agent and role', () => {
    const perms: PermissionRequest[] = [{
      requestId: '1',
      toolName: 'session_collab_request',
      input: {},
      allowAlwaysAllow: false,
      requestKind: 'session_agents_confirm',
      sessionAgentsConfirm: {
        profiles: [],
        launches: [{
          launchId: 'l1',
          agentId: 'claude-base',
          summary: 'review',
          title: 'DiffBot - Reviewer',
          config: { cwd: '/tmp' },
        }],
      },
    }]
    expect(getPendingReason(perms, null, null, tEn)).toBe('Launch DiffBot - Reviewer?')
  })

  it('summarizes two collab launches with names', () => {
    const perms: PermissionRequest[] = [{
      requestId: '1',
      toolName: 'session_collab_request',
      input: {},
      allowAlwaysAllow: false,
      requestKind: 'session_agents_confirm',
      sessionAgentsConfirm: {
        profiles: [],
        launches: [
          {
            launchId: 'l1',
            agentId: 'claude-base',
            summary: 'a',
            title: 'DiffBot',
            config: { cwd: '/tmp' },
          },
          {
            launchId: 'l2',
            agentId: 'codex-base',
            summary: 'b',
            title: 'TypeBot',
            config: { cwd: '/tmp' },
          },
        ],
      },
    }]
    expect(getPendingReason(perms, null, null, tEn)).toBe('Launch DiffBot + TypeBot?')
  })

  it('summarizes three or more collab launches by count', () => {
    const launches = [1, 2, 3].map((n) => ({
      launchId: `l${n}`,
      agentId: 'claude-base',
      summary: 't',
      title: `Agent${n}`,
      config: { cwd: '/tmp' },
    }))
    const perms: PermissionRequest[] = [{
      requestId: '1',
      toolName: 'session_collab_request',
      input: {},
      allowAlwaysAllow: false,
      requestKind: 'session_agents_confirm',
      sessionAgentsConfirm: { profiles: [], launches },
    }]
    expect(getPendingReason(perms, null, null, tEn)).toBe('Launch 3 agents?')
  })

  it('localizes collab chips to Chinese', () => {
    const perms: PermissionRequest[] = [{
      requestId: '1',
      toolName: 'session_collab_request',
      input: {},
      allowAlwaysAllow: false,
      requestKind: 'session_agents_confirm',
      sessionAgentsConfirm: {
        profiles: [],
        launches: [{
          launchId: 'l1',
          agentId: 'claude-base',
          summary: 'review',
          title: 'DiffBot - Reviewer',
          config: { cwd: '/tmp' },
        }],
      },
    }]
    expect(getPendingReason(perms, null, null, tZh)).toBe('启动 DiffBot - Reviewer？')
    expect(getPendingReason(
      [{
        requestId: '2',
        toolName: 'Write',
        input: {},
        allowAlwaysAllow: true,
      }],
      null,
      null,
      tZh,
    )).toBe('允许 Write？')
    expect(getPendingReason(undefined, null, {
      requestId: '3',
      planContent: 'x',
      planFilePath: '/tmp/p.md',
      allowedPrompts: [],
    }, tZh)).toBe('审核计划')
  })

  it('humanizes computer use grant with app name', () => {
    const perms: PermissionRequest[] = [{
      requestId: '1',
      toolName: 'computer_snapshot',
      input: {},
      allowAlwaysAllow: false,
      requestKind: 'computer_use_grant',
      computerUseGrant: { app: 'Safari', bundleId: 'com.apple.Safari', toolName: 'computer_snapshot' },
    }]
    expect(getPendingReason(perms, null, null, tEn)).toBe('Allow Safari?')
    expect(getPendingReason(perms, null, null, tZh)).toBe('允许 Safari？')
  })

  it('humanizes raw MCP tool ids for generic permissions', () => {
    const perms: PermissionRequest[] = [{
      requestId: '1',
      toolName: 'mcp__superone__session_rename',
      input: {},
      allowAlwaysAllow: true,
    }]
    expect(getPendingReason(perms, null, null, tEn)).toBe('Allow session rename?')
    expect(getPendingReason(perms, null, null, tZh)).toBe('允许 session rename？')
  })
})

describe('sessionNeedsUserInput', () => {
  it('is true only for a prompt, including a remote summary before hydration', () => {
    expect(sessionNeedsUserInput(undefined)).toBe(false)
    expect(sessionNeedsUserInput({ status: 'streaming' })).toBe(false)
    expect(sessionNeedsUserInput({ pendingQuestion: { requestId: 'q' } as AskUserQuestionRequest })).toBe(true)
    expect(sessionNeedsUserInput({ activityPendingCount: 1 })).toBe(true)
    expect(sessionNeedsUserInput({ activityPendingCount: 1, _historyHydrated: true })).toBe(false)
    expect(sessionNeedsUserInput({ pendingPermissions: [], _sideChatParentId: 'parent', activityPendingCount: 2 })).toBe(false)
  })
})

describe('sessionPendingReason', () => {
  const remote = { activityPendingCount: 1, activityPendingReason: { en: 'Allow Bash?', zh: '允许 Bash？' } }

  it('uses the host summary in the current language until the transcript loads', () => {
    expect(sessionPendingReason(remote, 'en', tEn)).toBe('Allow Bash?')
    expect(sessionPendingReason(remote, 'zh', tZh)).toBe('允许 Bash？')
    expect(sessionPendingReason({ ...remote, _historyHydrated: true }, 'en', tEn)).toBeNull()
    expect(sessionPendingReason({ ...remote, activityPendingCount: 0 }, 'en', tEn)).toBeNull()
  })

  it('prefers a request this window holds', () => {
    const pendingQuestion = { requestId: 'q', questions: [{ question: 'Which file?' }] } as AskUserQuestionRequest
    expect(sessionPendingReason({ ...remote, pendingQuestion }, 'en', tEn)).toBe('Which file?')
  })

  it('still says the session is waiting when the host sent no copy', () => {
    expect(sessionPendingReason({ activityPendingCount: 1 }, 'en', tEn)).toBe('Waiting for input')
  })
})

describe('projectFolderMark', () => {
  const running = { status: 'streaming' as const }
  const background = { status: 'background' as const }
  const asking = { pendingQuestion: { requestId: 'q' } as AskUserQuestionRequest }

  it('shows green for a streaming or background turn', () => {
    expect(projectFolderMark({ _sessions: { run: running } })).toBe('running')
    expect(projectFolderMark({ _sessions: { run: background } })).toBe('running')
  })

  it('keeps the red mark when a session is waiting on the user', () => {
    expect(projectFolderMark({
      _sessions: { run: running, ask: asking },
      unseenCompletedSessions: new Set(['done']),
    })).toBe('attention')
  })

  it('keeps the red mark when a running turn shares the folder with an unread completion', () => {
    expect(projectFolderMark({
      _sessions: { run: running },
      unseenCompletedSessions: new Set(['done']),
    })).toBe('attention')
  })

  it('shows red for an unread completion on its own', () => {
    expect(projectFolderMark({
      _sessions: {},
      unseenCompletedSessions: new Set(['done']),
    })).toBe('attention')
  })

  it('ignores a side chat and an unseen spawn child', () => {
    expect(projectFolderMark({
      _sessions: { side: { status: 'streaming', _sideChatParentId: 'parent' } },
    })).toBeNull()
    expect(projectFolderMark({
      _sessions: { child: { _parentSessionId: 'parent' } },
      unseenCompletedSessions: new Set(['child']),
    })).toBeNull()
  })
})

describe('environmentMark', () => {
  const running = { status: 'streaming' as const }
  const asking = { pendingQuestion: { requestId: 'q' } as AskUserQuestionRequest }

  it('shows green when any checkout is running and none need attention', () => {
    expect(environmentMark(
      { '/a': { _sessions: {} }, '/b': { _sessions: { run: running } } },
      [{ pathKey: '/a' }, { pathKey: '/b' }],
    )).toBe('running')
  })

  it('prefers red over green across checkouts', () => {
    expect(environmentMark(
      {
        '/a': { _sessions: { run: running } },
        '/b': { _sessions: {}, unseenCompletedSessions: new Set(['done']) },
      },
      [{ pathKey: '/a' }, { pathKey: '/b' }],
    )).toBe('attention')
    expect(environmentMark(
      {
        '/a': { _sessions: { run: running } },
        '/b': { _sessions: { ask: asking } },
      },
      [{ pathKey: '/a' }, { pathKey: '/b' }],
    )).toBe('attention')
  })

  it('ignores unseen spawn children and side chats', () => {
    expect(environmentMark(
      {
        '/a': {
          _sessions: {
            side: { status: 'streaming', _sideChatParentId: 'p' },
            child: { _parentSessionId: 'p' },
          },
          unseenCompletedSessions: new Set(['child']),
        },
      },
      [{ pathKey: '/a' }],
    )).toBeNull()
  })
})

describe('inputProjectPathKey', () => {
  it('names each project that has a session waiting on the user', () => {
    expect(inputProjectPathKey({
      '/b': { _sessions: { run: { status: 'streaming' } } },
      '/a': { _sessions: { ask: { pendingPlanApproval: { requestId: 'p' } as PlanApprovalRequest } } },
    })).toBe('/a')
  })
})

describe('isLiveSession', () => {
  it('should return true when isUnseen is true', () => {
    expect(isLiveSession(undefined, true)).toBe(true)
  })

  it('should return true when status is streaming', () => {
    expect(isLiveSession({ status: 'streaming' }, false)).toBe(true)
  })

  it('should return true while realtime voice is active', () => {
    expect(isLiveSession({ status: 'idle' }, false, true)).toBe(true)
  })

  it('should return false after realtime voice ends without unseen activity', () => {
    expect(isLiveSession({ status: 'idle' }, false, false)).toBe(false)
  })

  it('should return true when permissions are pending', () => {
    const session = {
      pendingPermissions: [
        { requestId: '1', toolName: 'Write', input: {}, allowAlwaysAllow: true },
      ] as PermissionRequest[],
    }
    expect(isLiveSession(session, false)).toBe(true)
  })

  it('should return true when pendingQuestion is set', () => {
    const session = {
      pendingQuestion: {
        requestId: '1',
        questions: [{ question: 'Q?', header: '', options: [], multiSelect: false }],
      } as AskUserQuestionRequest,
    }
    expect(isLiveSession(session, false)).toBe(true)
  })

  it('should return true when pendingPlanApproval is set', () => {
    const session = {
      pendingPlanApproval: {
        requestId: '1',
        planContent: 'plan',
        planFilePath: '/tmp/plan.md',
        allowedPrompts: [],
      } as PlanApprovalRequest,
    }
    expect(isLiveSession(session, false)).toBe(true)
  })

  it('should return true when awaitingAssistantReply', () => {
    expect(isLiveSession({ awaitingAssistantReply: true }, false)).toBe(true)
  })

  it('should return false when idle with no pending interactions', () => {
    expect(isLiveSession({ status: 'idle' }, false)).toBe(false)
  })

  it('should return false when session is undefined and not unseen', () => {
    expect(isLiveSession(undefined, false)).toBe(false)
  })

  it('should return false when isUnseen is undefined and session idle', () => {
    expect(isLiveSession({ status: 'idle' }, undefined)).toBe(false)
  })

  it('should return false for empty pendingPermissions', () => {
    expect(isLiveSession({ pendingPermissions: [] }, false)).toBe(false)
  })
})

describe('getSessionTitle', () => {
  it('returns first user text', () => {
    const messages: ChatMessage[] = [
      { id: '1', role: 'assistant', status: 'complete', content: [{ type: 'text', text: 'hi' }], createdAt: '2026-03-02T00:00:00.000Z', providerId: 'claude' },
      { id: '2', role: 'user', status: 'complete', content: [{ type: 'text', text: '  Hello world  ' }], createdAt: '2026-03-02T00:00:01.000Z', providerId: 'claude' },
    ]
    expect(getSessionTitle(messages)).toBe('Hello world')
  })

  it('returns null for empty messages', () => {
    expect(getSessionTitle([])).toBeNull()
    expect(getSessionTitle(undefined)).toBeNull()
  })
})

describe('withLiveSessionBrand', () => {
  const entry = {
    sessionId: 's1',
    title: 'Grok turn',
    lastActiveAt: '2026-01-01T00:00:00.000Z',
    provider: 'acp-grok' as const,
    messageCount: 1,
  }

  it('fills acpAgentId from live state when the history row omitted it', () => {
    expect(withLiveSessionBrand(entry, { sessionProvider: 'acp-grok', acpAgentId: 'grok-build' }).acpAgentId)
      .toBe('grok-build')
  })

  it('keeps a history-row acpAgentId ahead of live', () => {
    expect(withLiveSessionBrand(
      { ...entry, acpAgentId: 'kimi' },
      { sessionProvider: 'acp-grok', acpAgentId: 'grok-build' },
    ).acpAgentId).toBe('kimi')
  })

  it('fills provider from live when the history row has none', () => {
    const unbranded = { sessionId: entry.sessionId, title: entry.title, lastActiveAt: entry.lastActiveAt, messageCount: 1 }
    expect(withLiveSessionBrand(unbranded, { sessionProvider: 'acp-grok', acpAgentId: 'grok-build' }).provider)
      .toBe('acp-grok')
  })
})

describe('resolveSessionTitle', () => {
  it('prefers agent title then db then message then terminal', () => {
    expect(resolveSessionTitle('Agent', undefined, 'DB', 'term')).toBe('Agent')
    expect(resolveSessionTitle(null, [
      { id: '1', role: 'user', status: 'complete', content: [{ type: 'text', text: 'From msg' }], createdAt: '2026-03-02T00:00:00.000Z', providerId: 'claude' },
    ], 'DB', 'term')).toBe('DB')
    expect(resolveSessionTitle(null, [
      { id: '1', role: 'user', status: 'complete', content: [{ type: 'text', text: 'From msg' }], createdAt: '2026-03-02T00:00:00.000Z', providerId: 'claude' },
    ], null, 'term')).toBe('From msg')
    expect(resolveSessionTitle(null, undefined, 'DB', 'term')).toBe('DB')
    expect(resolveSessionTitle(null, undefined, null, 'term')).toBe('term')
    expect(resolveSessionTitle(null, undefined, null)).toBe(DEFAULT_SESSION_TITLE)
  })
})

describe('countBotAttention', () => {
  it('counts unread replies and waiting bots/rooms without double-counting a waiting item with unread', () => {
    expect(countBotAttention(
      [
        { unread: 2, state: 'idle' },
        { unread: 0, state: 'waiting' },
        { unread: 3, state: 'waiting' },
        { unread: 0, state: 'working' },
      ],
      [
        { unread: 1, waitingForUser: false },
        { unread: 0, waitingForUser: true },
        { unread: 0, waitingForUser: false },
      ],
    )).toBe(8)
    expect(countBotAttention([{ unread: 0, state: 'idle' }], [{ unread: 0, waitingForUser: false }])).toBe(0)
  })
})
