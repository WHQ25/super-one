/** @vitest-environment jsdom */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { parseSchemaForm } from '@superone/shared/schema-form'
import type { AgentEvent } from '@superone/shared/agent-types'
import type { BotHomeSendInput, BotHomeSendResult } from '@superone/shared/bot-home'

const mockSetActiveWorktree = vi.fn()
const mockWorktreeState: {
  pendingBaseBranch: string | null
  pendingMode: 'branch' | 'worktree' | 'in-place'
  pendingBranchName: string
  pendingCarryLocalChanges: boolean
  activePath: string | null
} = {
  pendingBaseBranch: null,
  pendingMode: 'branch',
  pendingBranchName: '',
  pendingCarryLocalChanges: false,
  activePath: null,
}

vi.mock('@/stores/app', () => ({
  useAppStore: {
    getState: () => ({
      getWorktreeState: () => mockWorktreeState,
      setActiveWorktree: mockSetActiveWorktree,
      clearWorktree: vi.fn().mockResolvedValue(undefined),
      clearWorktreeMirror: vi.fn(),
      sandboxCapability: null,
      currentProjectId: 'remote-project-1',
    }),
  },
}))
vi.mock('@/stores/activity-view-state', () => ({
  useActivityViewStateStore: { getState: () => ({ seedFromCurrent: vi.fn() }) },
}))
const mockMiniApps: Array<{ id: string; manifest: Record<string, unknown> }> = []
vi.mock('@/stores/miniapp', () => ({
  useMiniAppStore: { getState: () => ({ apps: mockMiniApps, openApps: {} }), setState: vi.fn() },
}))

const mockActivateWorktree = vi.fn().mockResolvedValue({ ok: true, path: '/wt/feature-x' })
const mockMiniAppAuthorize = vi.fn(async (appIds: string[], _projectDir: string, _sessionId: string) => appIds)
const mockActivateSession = vi.fn().mockResolvedValue(undefined)
const mockCodexGetAuthStatus = vi.fn().mockResolvedValue({ mode: 'auto', signedIn: false })
const mockEnvGetSession = vi.fn()
const mockEnvCreateSession = vi.fn()
const mockEnvSendSessionMessage = vi.fn()
const mockEnvListProjects = vi.fn()
const mockEnvRemoveSession = vi.fn()
/** A node's settings read; unreadable unless a test answers it. */
const mockEnvGetRemoteAgentSettings = vi.fn()
const mockToastError = vi.fn()

/** The request of the `index`th turn handed to a session's host. */
const sentTurn = (index = 0) => mockEnvSendSessionMessage.mock.calls[index]?.[1]
const sentText = (index = 0) => sentTurn(index)?.text as string

/** `window.environment.callSession`, which carries `/recap` for every environment. */
const mockEnvCallSession = vi.fn().mockResolvedValue({ ok: true })

vi.mock('sonner', () => ({
  toast: { error: (...args: unknown[]) => mockToastError(...args) },
}))
vi.mock('i18next', () => ({
  default: {
    t: (key: string, opts?: { message?: string }) => {
      if (key === 'chat.send.remoteUnavailable') return 'remote-unavailable'
      if (key === 'chat.send.failed') return `failed:${opts?.message ?? ''}`
      return key
    },
  },
}))

vi.stubGlobal('window', {
  agent: {
    resetSession: vi.fn().mockResolvedValue(undefined),
    parkSession: vi.fn().mockResolvedValue(undefined),
    prewarm: vi.fn().mockResolvedValue(undefined),
    activateSession: mockActivateSession,
  },
  app: {
    activateWorktree: mockActivateWorktree,
    trace: vi.fn(),
    getAppSettings: vi.fn().mockResolvedValue({ agentPreference: {} }),
    codexGetAuthStatus: mockCodexGetAuthStatus,
  },
  environment: {
    getSession: mockEnvGetSession,
    createSession: mockEnvCreateSession,
    sendSessionMessage: mockEnvSendSessionMessage,
    listProjects: mockEnvListProjects,
    removeSession: mockEnvRemoveSession,
    callSession: mockEnvCallSession,
    getRemoteAgentSettings: mockEnvGetRemoteAgentSettings,
    probeRemoteSandbox: vi.fn().mockRejectedValue(new Error('no probe')),
  },
  miniapp: { authorize: mockMiniAppAuthorize },
  dispatchEvent: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
})

await import('../index')
const { useChatStore } = await import('../index')
const { createDefaultPerSessionState, createDefaultProjectState } = await import('../defaults')
const { useDraftsStore } = await import('../../drafts')
const { _resetDraftSessionMap, claimDraftForSession, getDraftIdForSession } = await import('./draft-promote')
const { _clearNodePrefsCache } = await import('./prefs-cache')

function seedProject(path: string, sessionId: string, sessionPatch: Partial<ReturnType<typeof createDefaultPerSessionState>> = {}) {
  const proj = createDefaultProjectState()
  proj._activeSessionId = sessionId
  proj._sessions = { [sessionId]: { ...createDefaultPerSessionState(), ...sessionPatch } }
  useChatStore.setState({
    projectSessions: { [path]: proj },
    activeProject: path,
    remoteSessions: {},
  })
}

function getActiveSession(path: string) {
  const proj = useChatStore.getState().projectSessions[path]
  const sid = proj._activeSessionId!
  return proj._sessions[sid]
}

beforeEach(() => {
  useChatStore.setState({
    projectSessions: {},
    activeProject: null,
    remoteSessions: {},
    _previousFocusedSession: null,
    harnessResources: { claude: null, codex: null, 'acp-grok': null, 'acp-antigravity': null, opencode: null, cursor: null },
    initializedHarnesses: new Set(),
  })
  mockWorktreeState.pendingBaseBranch = null
  mockWorktreeState.pendingMode = 'branch'
  mockWorktreeState.pendingBranchName = ''
  mockWorktreeState.pendingCarryLocalChanges = false
  mockActivateWorktree.mockReset().mockResolvedValue({ ok: true, path: '/wt/feature-x' })
  mockEnvCallSession.mockReset().mockResolvedValue({ ok: true })
  mockSetActiveWorktree.mockReset()
  mockMiniAppAuthorize.mockReset().mockImplementation(async (appIds: string[]) => appIds)
  mockActivateSession.mockReset().mockResolvedValue(undefined)
  mockCodexGetAuthStatus.mockReset().mockResolvedValue({ mode: 'auto', signedIn: false })
  mockEnvGetSession.mockReset().mockResolvedValue(null)
  // This desktop's host keeps the draft's id; a node names its own.
  mockEnvCreateSession.mockReset().mockImplementation(async (_connectionId: string, input: { selections?: { sessionId?: string } }) => ({
    sessionId: input.selections?.sessionId ?? 'node-sid-1',
    title: 'New session',
    lastActiveAt: new Date().toISOString(),
    messageCount: 0,
  }))
  mockEnvListProjects.mockReset().mockImplementation(async (connectionId: string) => connectionId === 'local'
    ? [{ projectId: 'local-project-1', path: '/proj' }]
    : [{ projectId: 'remote-project-1', path: '/work/app' }])
  mockEnvRemoveSession.mockReset().mockResolvedValue(undefined)
  mockEnvGetRemoteAgentSettings.mockReset().mockRejectedValue(new Error('unreadable'))
  _clearNodePrefsCache()
  mockEnvSendSessionMessage.mockReset().mockResolvedValue({
    sessionId: 'node-sid-1',
    status: 'idle',
    harnessId: 'codex',
    transcript: [
      { id: 'u1', role: 'user', text: 'hello', createdAt: Date.now() },
      { id: 'a1', role: 'assistant', text: '[codex] done', createdAt: Date.now() },
    ],
  })
  mockToastError.mockReset()
  mockMiniApps.length = 0
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('sendMessageImpl: Bot Home', () => {
  it('sends a follow-up immediately and drops the harness queue while a task is running', async () => {
    const homeSend = vi.fn(async (_input: BotHomeSendInput): Promise<BotHomeSendResult> => ({
      request: { requestId: 'req-2' },
      invocation: { invocationId: 'inv-2' },
    } as BotHomeSendResult))
    window.app.bots = { homeSend } as unknown as typeof window.app.bots
    const sessionId = 'bot-home:bot-1'
    seedProject('/bots/bot-1', sessionId, {
      status: 'streaming',
      preferredProvider: 'claude',
      sessionProvider: 'claude',
      messages: [{
        id: 'u1',
        role: 'user',
        status: 'complete',
        providerId: 'claude',
        content: [{ type: 'text', text: 'first' }],
        createdAt: '2026-01-01T00:00:00.000Z',
      }],
      queuedMessages: [{
        id: 'stuck',
        role: 'user',
        status: 'complete',
        providerId: 'claude',
        content: [{ type: 'text', text: 'stuck' }],
        createdAt: '2026-01-01T00:00:01.000Z',
      }],
    })

    await useChatStore.getState().sendMessage('openai 有什么新闻?')

    const session = getActiveSession('/bots/bot-1')
    expect(session.queuedMessages).toEqual([])
    expect(session.messages.map((message) => message.role === 'user' ? message.content : null).flat()).toContainEqual(
      { type: 'text', text: 'openai 有什么新闻?' },
    )
    expect(homeSend).toHaveBeenCalledTimes(1)
    expect(homeSend.mock.calls[0]?.[0]).toMatchObject({ botId: 'bot-1', text: 'openai 有什么新闻?' })
    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
  })
})

describe('sendMessageImpl: remote node', () => {
  const remotePath = 'remote:env-1:/work/app'

  it('consumes the saved draft when the node replaces the composer session id', async () => {
    _resetDraftSessionMap()
    const deleteDraft = vi.fn().mockResolvedValue(undefined)
    window.environment.deleteDraft = deleteDraft
    useDraftsStore.setState({ byConnection: {}, discardedIds: {}, leases: {} })
    seedProject(remotePath, 'local-draft-sid', {
      preferredProvider: 'claude', draftId: 'saved-draft', draftText: '',
    })
    claimDraftForSession('local-draft-sid', 'saved-draft')
    try {
      await useChatStore.getState().sendMessage('hello')
      await vi.waitFor(() => expect(deleteDraft).toHaveBeenCalledWith('env-1', 'saved-draft'))
      expect(mockEnvSendSessionMessage).toHaveBeenCalledTimes(1)
      expect(getActiveSession(remotePath).messages).toHaveLength(1)
      expect(getActiveSession(remotePath).draftId).toBeNull()
      expect(getDraftIdForSession('local-draft-sid')).toBeUndefined()
      expect(getDraftIdForSession('node-sid-1')).toBeUndefined()
    } finally {
      _resetDraftSessionMap()
      useDraftsStore.setState({ byConnection: {}, discardedIds: {}, leases: {} })
    }
  })

  it('paints the first turn immediately while the remote worktree is still preparing', async () => {
    seedProject(remotePath, 'local-draft-sid', { preferredProvider: 'claude' })
    mockWorktreeState.pendingBaseBranch = 'main'
    mockWorktreeState.pendingBranchName = 'feature-x'
    let finishWorktree!: (value: { ok: true; path: string }) => void
    mockActivateWorktree.mockReturnValueOnce(new Promise(resolve => { finishWorktree = resolve }))

    const sending = useChatStore.getState().sendMessage('hello')
    const staged = getActiveSession(remotePath)
    expect(staged.messages).toHaveLength(1)
    expect(staged.messages[0]).toMatchObject({ role: 'user', content: [{ type: 'text', text: 'hello' }] })
    expect(staged.awaitingAssistantReply).toBe(true)
    expect(mockEnvCreateSession).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(mockActivateWorktree).toHaveBeenCalled())

    finishWorktree({ ok: true, path: '/work/feature-x' })
    await sending

    const session = getActiveSession(remotePath)
    expect(session.messages.map(message => message.id)).toEqual([staged.messages[0].id])
    expect(session.cwd).toBe('/work/feature-x')
    expect(sentTurn()).toMatchObject({ cwdHostPath: '/work/feature-x', clientMessageId: staged.messages[0].id })
  })

  it('keeps the staged send on its original session when focus changes during worktree preparation', async () => {
    seedProject(remotePath, 'original', { preferredProvider: 'claude' })
    mockWorktreeState.pendingBaseBranch = 'main'
    mockWorktreeState.pendingBranchName = 'feature-x'
    let finishWorktree!: (value: { ok: true; path: string }) => void
    mockActivateWorktree.mockReturnValueOnce(new Promise(resolve => { finishWorktree = resolve }))
    const sending = useChatStore.getState().sendMessage('original turn')
    await vi.waitFor(() => expect(mockActivateWorktree).toHaveBeenCalled())
    useChatStore.setState(state => {
      const project = state.projectSessions[remotePath]
      return { projectSessions: { ...state.projectSessions, [remotePath]: {
        ...project, _activeSessionId: 'sibling', _sessions: {
          ...project._sessions, sibling: createDefaultPerSessionState(),
        },
      } } }
    })
    finishWorktree({ ok: true, path: '/work/feature-x' })
    await sending
    const project = useChatStore.getState().projectSessions[remotePath]
    expect(project._activeSessionId).toBe('sibling')
    expect(project._sessions.sibling.messages).toEqual([])
    expect(project._sessions.sibling.cwd).toBe('')
    expect(project._sessions['node-sid-1'].messages[0].content).toEqual([{ type: 'text', text: 'original turn' }])
    expect(sentTurn()).toMatchObject({ sessionId: 'node-sid-1', cwdHostPath: '/work/feature-x' })
  })

  it('paints before reading a mentioned resource and keeps its returned text on the sent message', async () => {
    seedProject(remotePath, 'local-draft-sid', { preferredProvider: 'claude' })
    const resource = { server: 'docs', uri: 'docs://intro', text: 'Resource contents' }
    let finishRead!: (value: { ok: true; value: typeof resource[] }) => void
    const readResource = vi.fn().mockReturnValue(new Promise(resolve => { finishRead = resolve }))
    window.environment.mcpAppMentionRead = readResource
    const sending = useChatStore.getState().sendMessage('Read this', undefined, [
      { kind: 'mcp-resource', value: 'docs:docs://intro', displayName: 'Intro' },
    ])
    const staged = getActiveSession(remotePath).messages[0]
    expect(staged.content).toEqual([{ type: 'text', text: 'Read this' }])
    await vi.waitFor(() => expect(readResource).toHaveBeenCalled())
    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
    finishRead({ ok: true, value: [resource] })
    await sending
    expect(getActiveSession(remotePath).messages[0].content).toEqual(sentTurn().userMessageContent)
    expect(sentText()).toContain('Resource contents')
    expect(staged.content).toHaveLength(1)
  })

  it('keeps a failed worktree preparation on the staged bubble and settles sending', async () => {
    seedProject(remotePath, 'local-draft-sid', { preferredProvider: 'claude' })
    mockWorktreeState.pendingBaseBranch = 'main'
    mockWorktreeState.pendingBranchName = 'feature-x'
    mockActivateWorktree.mockResolvedValueOnce({ ok: false, error: 'Branch already exists' })

    await useChatStore.getState().sendMessage('hello')

    const session = getActiveSession(remotePath)
    expect(session.messages).toHaveLength(1)
    expect(session.messages[0].metadata?.sendFailure?.error).toBe('Branch already exists')
    expect(session.awaitingAssistantReply).toBe(false)
    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
  })

  it('paints the user bubble before the node creates the session', async () => {
    seedProject(remotePath, 'local-draft-sid', {
      preferredProvider: 'claude',
      sessionProvider: null,
    })
    let releaseCreate!: (value: { sessionId: string; title: null; lastActiveAt: string; messageCount: number }) => void
    mockEnvCreateSession.mockReturnValueOnce(new Promise((resolve) => { releaseCreate = resolve }))

    const sending = useChatStore.getState().sendMessage('hello')

    await vi.waitFor(() => {
      const draft = useChatStore.getState().projectSessions[remotePath]._sessions['local-draft-sid']
      expect(draft.messages).toHaveLength(1)
      expect(draft.messages[0]).toMatchObject({ role: 'user', providerId: 'local' })
      expect(draft.messages[0].metadata?.sendFailure).toBeUndefined()
      expect(draft.awaitingAssistantReply).toBe(true)
    })
    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()

    releaseCreate({ sessionId: 'node-sid-1', title: null, lastActiveAt: '', messageCount: 0 })
    await sending

    const sess = useChatStore.getState().projectSessions[remotePath]._sessions['node-sid-1']
    expect(sess.messages).toHaveLength(1)
    expect(sess.messages[0].metadata?.sendFailure).toBeUndefined()
    expect(sess.awaitingAssistantReply).toBe(true)
    expect(mockEnvSendSessionMessage).toHaveBeenCalledTimes(1)
  })

  it('marks the painted bubble failed when the node refuses to create the session, without a toast', async () => {
    seedProject(remotePath, 'local-draft-sid', {
      preferredProvider: 'claude',
      sessionProvider: null,
    })
    mockEnvCreateSession.mockRejectedValueOnce(new Error('harness not ready: claude'))

    await useChatStore.getState().sendMessage('hello')

    const sess = getActiveSession(remotePath)
    expect(sess.messages).toHaveLength(1)
    expect(sess.messages[0].metadata?.sendFailure?.error).toContain('not ready')
    expect(sess.awaitingAssistantReply).toBe(false)
    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
    expect(mockToastError).not.toHaveBeenCalled()
  })

  it('materializes a node session when the active id is only a local draft', async () => {
    // Default preferredProvider is claude (Claude Code tab); must not force codex.
    seedProject(remotePath, 'local-draft-sid', {
      preferredProvider: 'claude',
      sessionProvider: null,
    })
    mockEnvSendSessionMessage.mockResolvedValueOnce({
      sessionId: 'node-sid-1',
      status: 'idle',
      harnessId: 'claude',
      transcript: [
        { id: 'u1', role: 'user', text: 'hello', createdAt: Date.now() },
        { id: 'a1', role: 'assistant', text: '[claude] done', createdAt: Date.now() },
      ],
    })

    await useChatStore.getState().sendMessage('hello')

    expect(mockEnvGetSession).toHaveBeenCalledWith('env-1', 'local-draft-sid')
    expect(mockEnvCreateSession).toHaveBeenCalledWith(
      'env-1',
      expect.objectContaining({ projectId: 'remote-project-1', harnessId: 'claude' }),
    )
    // A node names its own session: it is given no draft id.
    expect(mockEnvCreateSession.mock.calls[0][1]).not.toHaveProperty('selections')
    expect(mockEnvSendSessionMessage).toHaveBeenCalledWith(
      'env-1',
      expect.objectContaining({
        sessionId: 'node-sid-1',
        text: 'hello',
        projectPath: remotePath,
        providerId: 'claude',
      }),
    )
    expect(mockEnvSendSessionMessage).toHaveBeenCalledTimes(1)

    const proj = useChatStore.getState().projectSessions[remotePath]
    expect(proj._activeSessionId).toBe('node-sid-1')
    // The turn settles on the session's own stream, not from the send's reply.
    const turn = { projectPath: remotePath, sessionId: 'node-sid-1' }
    useChatStore.getState().handleAgentEvent({ ...turn, type: 'message_start', message: { id: 'a1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' } } as AgentEvent)
    useChatStore.getState().handleAgentEvent({ ...turn, type: 'message_complete', messageId: 'a1' } as AgentEvent)
    useChatStore.getState().handleAgentEvent({ ...turn, type: 'status_change', status: 'idle' } as AgentEvent)
    const sess = useChatStore.getState().projectSessions[remotePath]._sessions['node-sid-1']
    expect(sess.awaitingAssistantReply).toBe(false)
    expect(sess.status).toBe('idle')
  })

  it('uses preferredProvider claude when sessionProvider is still null', async () => {
    seedProject(remotePath, 'draft-claude', {
      preferredProvider: 'claude',
      sessionProvider: null,
    })
    mockEnvSendSessionMessage.mockResolvedValueOnce({
      sessionId: 'node-sid-1',
      status: 'idle',
      harnessId: 'claude',
      transcript: [],
    })

    await useChatStore.getState().sendMessage('hi claude')

    expect(mockEnvCreateSession).toHaveBeenCalledWith(
      'env-1',
      expect.objectContaining({ harnessId: 'claude' }),
    )
    expect(mockEnvSendSessionMessage).toHaveBeenCalledWith(
      'env-1',
      expect.objectContaining({ providerId: 'claude' }),
    )
  })

  it("runs a remote draft's first turn with its node's defaults", async () => {
    mockEnvGetRemoteAgentSettings.mockResolvedValue({
      claude: { defaultModel: 'node-model', defaultEffort: '', permissionMode: 'plan', sandboxMode: '', disabledSkills: [], askUserQuestionPreviewFormat: '' },
      codex: { defaultModel: '', defaultEffort: '', permissionPreset: '' },
      experimentalClaudeOpenAiChatEnabled: false,
      defaultLaunchPreapprovalEnabled: false,
      experimentalMeshEnabled: false,
    })
    // Seeded before the node answered, the way a draft opened at startup is.
    seedProject(remotePath, 'local-draft-sid', { preferredProvider: 'claude', selectedModel: 'local-model', permissionMode: 'default' })
    useChatStore.setState((state) => ({ projectSessions: { ...state.projectSessions, [remotePath]: {
      ...state.projectSessions[remotePath],
      claudeModels: ['local-model', 'node-model'].map((id) => ({ id, name: id, description: '' })),
    } } }))

    await useChatStore.getState().sendMessage('hello')

    expect(sentTurn()).toMatchObject({ model: 'node-model', permissionMode: 'plan' })
  })

  it("never reads a node's defaults for a session the node has taken a turn in", async () => {
    seedProject(remotePath, 'node-sid-1', {
      preferredProvider: 'claude',
      sessionProvider: 'claude',
      messages: [{ id: 'a0', role: 'assistant', content: [{ type: 'text', text: 'hi' }], status: 'complete', createdAt: '', providerId: 'claude' }],
    })

    await useChatStore.getState().sendMessage('again')

    expect(mockEnvSendSessionMessage).toHaveBeenCalledTimes(1)
    expect(mockEnvGetRemoteAgentSettings).not.toHaveBeenCalled()
  })

  it('passes selectedModel on remote claude send', async () => {
    seedProject(remotePath, 'node-model-sid', {
      preferredProvider: 'claude',
      sessionProvider: 'claude',
      selectedModel: 'claude-opus-4-1',
    })
    mockEnvGetSession.mockResolvedValueOnce({
      sessionId: 'node-model-sid',
      harnessId: 'claude',
      status: 'idle',
      transcript: [],
    })
    mockEnvSendSessionMessage.mockResolvedValueOnce({
      sessionId: 'node-model-sid',
      status: 'idle',
      harnessId: 'claude',
      transcript: [],
    })

    await useChatStore.getState().sendMessage('use opus')

    expect(mockEnvSendSessionMessage).toHaveBeenCalledWith(
      'env-1',
      expect.objectContaining({
        sessionId: 'node-model-sid',
        model: 'claude-opus-4-1',
        providerId: 'claude',
      }),
    )
  })

  it('intercepts /clear on remote without session.send', async () => {
    seedProject(remotePath, 'node-clear-sid', {
      preferredProvider: 'claude',
      sessionProvider: 'claude',
    })
    mockEnvGetSession.mockResolvedValueOnce({
      sessionId: 'node-clear-sid',
      harnessId: 'claude',
      status: 'idle',
      transcript: [],
    })

    await useChatStore.getState().sendMessage('/clear')

    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
  })

  it('does not intercept Cursor /workflows on remote as a host command', async () => {
    seedProject(remotePath, 'cursor-wf-sid', {
      preferredProvider: 'cursor',
      sessionProvider: 'cursor',
    })
    mockEnvSendSessionMessage.mockResolvedValueOnce({
      sessionId: 'cursor-wf-sid',
      status: 'idle',
      harnessId: 'claude',
      transcript: [],
    })

    await useChatStore.getState().sendMessage('/workflows')

    expect(mockEnvSendSessionMessage).toHaveBeenCalled()
  })

  it('intercepts Cursor /clear on remote without session.send', async () => {
    seedProject(remotePath, 'cursor-clear-sid', {
      preferredProvider: 'cursor',
      sessionProvider: 'cursor',
    })

    await useChatStore.getState().sendMessage('/clear')

    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
  })

  it('uses codex when the session is on the codex tab', async () => {
    seedProject(remotePath, 'draft-codex', {
      preferredProvider: 'codex',
      sessionProvider: 'codex',
      selectedCodexModel: 'gpt-5.6',
      selectedCodexReasoningEffort: 'xhigh',
    })
    useChatStore.setState((state) => ({
      projectSessions: {
        ...state.projectSessions,
        [remotePath]: {
          ...state.projectSessions[remotePath],
          codexModels: [{
            id: 'gpt-5.6',
            name: 'GPT-5.6',
            description: '',
            supportedReasoningEfforts: [{ value: 'xhigh', description: 'Extra High' }],
          }],
        },
      },
    }))

    await useChatStore.getState().sendMessage('hi codex')

    expect(mockEnvCreateSession).toHaveBeenCalledWith(
      'env-1',
      expect.objectContaining({ harnessId: 'codex' }),
    )
    expect(mockEnvSendSessionMessage).toHaveBeenCalledWith(
      'env-1',
      expect.objectContaining({ providerId: 'codex', model: 'gpt-5.6', effort: 'xhigh', turnKind: 'run' }),
    )
    // A node's Codex turn goes through session.send, not this desktop's Codex runner.
  })

  it('reuses an existing node session without creating another', async () => {
    seedProject(remotePath, 'node-sid-live')
    mockEnvGetSession.mockResolvedValueOnce({
      sessionId: 'node-sid-live',
      harnessId: 'claude',
      status: 'idle',
      transcript: [],
    })
    mockEnvSendSessionMessage.mockResolvedValueOnce({
      sessionId: 'node-sid-live',
      status: 'idle',
      harnessId: 'codex',
      transcript: [
        { id: 'u1', role: 'user', text: 'hi', createdAt: Date.now() },
        { id: 'a1', role: 'assistant', text: '[codex] done', createdAt: Date.now() },
      ],
    })

    await useChatStore.getState().sendMessage('hi')

    expect(mockEnvCreateSession).not.toHaveBeenCalled()
    expect(mockEnvSendSessionMessage).toHaveBeenCalledWith(
      'env-1',
      expect.objectContaining({
        sessionId: 'node-sid-live',
        text: 'hi',
        projectPath: remotePath,
      }),
    )
  })

  it('keeps a remote send the node never took on its bubble, without a toast', async () => {
    seedProject(remotePath, 'node-sid-fail', {
      preferredProvider: 'claude',
      sessionProvider: 'claude',
    })
    mockEnvGetSession.mockResolvedValueOnce({
      sessionId: 'node-sid-fail',
      harnessId: 'claude',
      status: 'idle',
      transcript: [],
    })
    mockEnvSendSessionMessage.mockRejectedValueOnce(new Error('rpc timeout: session.send'))

    await useChatStore.getState().sendMessage('hello')

    const sess = getActiveSession(remotePath)
    expect(sess.awaitingAssistantReply).toBe(false)
    expect(sess.status).toBe('idle')
    expect(sess.messages.at(-1)?.metadata?.sendFailure).toEqual({ error: 'rpc timeout: session.send' })
    expect(mockToastError).not.toHaveBeenCalled()
  })

  it('leaves the turn to the session stream once the node took the message', async () => {
    seedProject(remotePath, 'node-sid-detached', {
      preferredProvider: 'claude',
      sessionProvider: 'claude',
    })
    mockEnvGetSession.mockResolvedValueOnce({
      sessionId: 'node-sid-detached',
      harnessId: 'claude',
      status: 'idle',
      transcript: [],
    })
    mockEnvSendSessionMessage.mockResolvedValueOnce({ sessionId: 'node-sid-detached', status: 'streaming', transcript: [] })

    await useChatStore.getState().sendMessage('hello')

    const sess = getActiveSession(remotePath)
    expect(sess.messages.at(-1)?.metadata?.sendFailure).toBeUndefined()
    expect(sess.awaitingAssistantReply).toBe(true)
    // The turn settles on its events, not on the record the send answered with.
    expect(sess.status).toBe('idle')
    useChatStore.getState().handleAgentEvent({ projectPath: remotePath, sessionId: 'node-sid-detached', type: 'status_change', status: 'streaming' } as AgentEvent)
    expect(getActiveSession(remotePath).status).toBe('streaming')
  })
})


describe('sendMessageImpl: worktree activation', () => {
  it('activates worktree, sets active worktree, and resets session state on success', async () => {
    seedProject('/proj', 'sid-1', { messages: [{ id: 'old', role: 'user', content: [{ type: 'text', text: 'old' }], status: 'complete', createdAt: '', providerId: 'claude' }] })
    mockWorktreeState.pendingBaseBranch = 'main'
    mockWorktreeState.pendingMode = 'branch'
    mockWorktreeState.pendingBranchName = 'feature-x'
    mockWorktreeState.pendingCarryLocalChanges = true

    await useChatStore.getState().sendMessage('hello')

    expect(mockActivateWorktree).toHaveBeenCalledWith('/proj', {
      baseBranch: 'main',
      mode: 'branch',
      branchName: 'feature-x',
      carryLocalChanges: true,
    })
    expect(mockSetActiveWorktree).toHaveBeenCalledWith('/proj', '/wt/feature-x')
    const sess = getActiveSession('/proj')
    expect(sess.cwd).toBe('/wt/feature-x')
    expect(sess._gitBranch).toBe('feature-x')
    expect(sess._worktreePath).toBe('/wt/feature-x')
    expect(sess.totalCostUsd).toBe(0)
    expect(sess.contextTokens).toBe(0)
    expect(mockEnvSendSessionMessage).toHaveBeenCalledWith('local', expect.objectContaining({ text: 'hello' }))
  })

  it('records baseBranch as _gitBranch when mode is not branch', async () => {
    seedProject('/proj', 'sid-1')
    mockWorktreeState.pendingBaseBranch = 'develop'
    mockWorktreeState.pendingMode = 'in-place' as never
    mockActivateWorktree.mockResolvedValueOnce({ ok: true, path: '/proj' })

    await useChatStore.getState().sendMessage('hi')

    const sess = getActiveSession('/proj')
    expect(sess._gitBranch).toBe('develop')
  })

  it('returns early without IPC when branch mode is missing a branch name', async () => {
    seedProject('/proj', 'sid-1')
    mockWorktreeState.pendingBaseBranch = 'main'
    mockWorktreeState.pendingMode = 'branch'
    mockWorktreeState.pendingBranchName = '   '

    await useChatStore.getState().sendMessage('hello')

    expect(mockActivateWorktree).not.toHaveBeenCalled()
    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
    expect(getActiveSession('/proj').messages[0].metadata?.sendFailure?.error).toBe('Branch mode requires a branch name')
  })

  it('aborts when activateWorktree returns ok=false', async () => {
    seedProject('/proj', 'sid-1')
    mockWorktreeState.pendingBaseBranch = 'main'
    mockWorktreeState.pendingMode = 'branch'
    mockWorktreeState.pendingBranchName = 'feature-x'
    mockActivateWorktree.mockResolvedValueOnce({ ok: false, error: 'dirty tree' })

    await useChatStore.getState().sendMessage('hello')

    expect(mockSetActiveWorktree).not.toHaveBeenCalled()
    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
    expect(getActiveSession('/proj').messages[0].metadata?.sendFailure?.error).toBe('dirty tree')
  })
})

describe('sendMessageImpl: early returns', () => {
  it('returns silently when activeProject is null', async () => {
    useChatStore.setState({ activeProject: null })
    await useChatStore.getState().sendMessage('hello')
    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
  })

  it('returns silently when active session is a remote session', async () => {
    seedProject('/proj', 'sid-remote')
    useChatStore.setState({ remoteSessions: { '/proj': ['sid-remote'] } })

    await useChatStore.getState().sendMessage('hello')

    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
  })
})

describe('sendMessageImpl: intercepted commands', () => {
  it('routes /clear through CLAUDE_INTERCEPTED_COMMANDS and skips IPC send', async () => {
    seedProject('/proj', 'sid-1', {
      messages: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: 'prev' }], status: 'complete', createdAt: '', providerId: 'claude' }],
    })

    await useChatStore.getState().sendMessage('/clear')

    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
    const sess = getActiveSession('/proj')
    expect(sess.messages).toEqual([])
  })

  it('routes /provider to openProviderPopup and skips IPC send', async () => {
    seedProject('/proj', 'sid-1')

    await useChatStore.getState().sendMessage('/provider')

    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
  })

  it('routes Claude /workflows to openWorkflowsPopup and skips IPC send', async () => {
    seedProject('/proj', 'sid-1')

    await useChatStore.getState().sendMessage('/workflows')

    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
    expect(getActiveSession('/proj').slashCommandOutput).toEqual({ command: 'workflows', content: '' })
    expect(getActiveSession('/proj').messages).toEqual([])
  })

  it('routes ACP /workflows to openWorkflowsPopup and skips IPC send', async () => {
    seedProject('/proj', 'sid-grok-wf', {
      sessionProvider: 'acp-grok',
      preferredProvider: 'acp-grok',
      acpAgentId: 'grok-build',
    })

    await useChatStore.getState().sendMessage('/workflows')

    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
    expect(getActiveSession('/proj').slashCommandOutput).toEqual({ command: 'workflows', content: '' })
    expect(getActiveSession('/proj').messages).toEqual([])
  })

  it('routes ACP /mcp to openMcpPopup and skips IPC send', async () => {
    seedProject('/proj', 'sid-grok-mcp', {
      sessionProvider: 'acp-grok',
      preferredProvider: 'acp-grok',
      acpAgentId: 'grok-build',
    })

    await useChatStore.getState().sendMessage('/mcp')

    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
    expect(getActiveSession('/proj').slashCommandOutput).toEqual({ command: 'mcp', content: '' })
    expect(getActiveSession('/proj').messages).toEqual([])
  })

  it('routes Cursor /clear through host intercept and skips IPC send', async () => {
    seedProject('/proj', 'sid-cursor', {
      sessionProvider: 'cursor',
      preferredProvider: 'cursor',
    })

    await useChatStore.getState().sendMessage('/clear')

    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
    const sess = getActiveSession('/proj')
    expect(sess.messages).toEqual([])
  })

  it('routes Cursor /mcp through host intercept and skips IPC send', async () => {
    seedProject('/proj', 'sid-cursor-mcp', {
      sessionProvider: 'cursor',
      preferredProvider: 'cursor',
    })

    await useChatStore.getState().sendMessage('/mcp')

    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
    expect(getActiveSession('/proj').slashCommandOutput).toEqual({ command: 'mcp', content: '' })
    expect(getActiveSession('/proj').messages).toEqual([])
  })

  it('does not intercept Cursor /workflows as a host command', async () => {
    seedProject('/proj', 'sid-cursor-wf', {
      sessionProvider: 'cursor',
      preferredProvider: 'cursor',
    })

    await useChatStore.getState().sendMessage('/workflows')

    expect(mockEnvSendSessionMessage).toHaveBeenCalled()
  })

  it('opens the branch review picker without sending an invalid review request', async () => {
    seedProject('/proj', 'sid-1', { sessionProvider: 'codex', preferredProvider: 'codex' })

    await useChatStore.getState().sendMessage('/review branch')

    const project = useChatStore.getState().projectSessions['/proj']
    expect(project.showReviewPanel).toBe(true)
    expect(project.reviewPanelInitialMode).toBe('branch')
  })

  it('intercepts Grok /recap and requests a session recap without sending a turn', async () => {
    mockEnvCallSession.mockClear()
    seedProject('/proj', 'sid-grok', {
      sessionProvider: 'acp-grok',
      preferredProvider: 'acp-grok',
      acpAgentId: 'grok-build',
    })

    await useChatStore.getState().sendMessage('/recap')

    expect(mockEnvCallSession).toHaveBeenCalledWith('local', 'sid-grok', 'session.recap', { auto: false })
    expect(mockEnvSendSessionMessage).not.toHaveBeenCalled()
    expect(getActiveSession('/proj').messages).toEqual([])
    // RPC resolved true — stay in generating state until session_recap arrives.
    expect(getActiveSession('/proj').isRecapping).toBe(true)
  })

  it('clears isRecapping when the recap request returns ok=false', async () => {
    mockEnvCallSession.mockClear().mockResolvedValue({ ok: false })
    seedProject('/proj', 'sid-grok', {
      sessionProvider: 'acp-grok',
      preferredProvider: 'acp-grok',
      acpAgentId: 'grok-build',
    })

    await useChatStore.getState().sendMessage('/recap')

    expect(getActiveSession('/proj').isRecapping).toBe(false)
  })

  it('creates a Grok session with its acpAgentId so the main process can persist the brand', async () => {
    seedProject('/proj', 'sid-grok', {
      sessionProvider: 'acp-grok',
      preferredProvider: 'acp-grok',
      acpAgentId: 'grok-build',
    })

    await useChatStore.getState().sendMessage('hello grok')

    expect(mockEnvCreateSession).toHaveBeenCalledWith('local', expect.objectContaining({
      harnessId: 'acp-grok',
      selections: { sessionId: 'sid-grok', acpAgentId: 'grok-build' },
    }))
    expect(mockEnvSendSessionMessage).toHaveBeenCalledTimes(1)
    expect(sentTurn()).toMatchObject({
      sessionId: 'sid-grok',
      providerId: 'acp-grok',
      text: 'hello grok',
    })
  })

  it('does not intercept /recap for non-Grok ACP agents', async () => {
    mockEnvCallSession.mockClear()
    seedProject('/proj', 'sid-other', {
      sessionProvider: 'acp-grok',
      preferredProvider: 'acp-grok',
      acpAgentId: 'opencode',
    })

    await useChatStore.getState().sendMessage('/recap')

    expect(mockEnvCallSession).not.toHaveBeenCalled()
    expect(mockEnvSendSessionMessage).toHaveBeenCalled()
  })
})

describe('sendMessageImpl: mosaic session scope', () => {
  function seedTwoSessions(
    activeSid: string,
    scopedSid: string,
    patches: {
      active?: Partial<ReturnType<typeof createDefaultPerSessionState>>
      scoped?: Partial<ReturnType<typeof createDefaultPerSessionState>>
    } = {},
  ) {
    const proj = createDefaultProjectState()
    proj._activeSessionId = activeSid
    proj._sessions = {
      [activeSid]: {
        ...createDefaultPerSessionState(),
        messages: [{ id: 'old', role: 'user', content: [{ type: 'text', text: 'from-old' }], status: 'complete', createdAt: '', providerId: 'claude' }],
        ...patches.active,
      },
      [scopedSid]: {
        ...createDefaultPerSessionState(),
        messages: [],
        ...patches.scoped,
      },
    }
    useChatStore.setState({
      projectSessions: { '/proj': proj },
      activeProject: '/proj',
      remoteSessions: {},
    })
  }

  it('routes the user message and IPC sessionId to the scoped tile, not the project-active session', async () => {
    // Mosaic: tile shows draft "sid-new" while project-active is still "sid-old" (focus switch in flight).
    seedTwoSessions('sid-old', 'sid-new')

    await useChatStore.getState().sendMessage(
      'hello from new tile',
      undefined,
      undefined,
      undefined,
      { projectPath: '/proj', sessionId: 'sid-new' },
    )

    const proj = useChatStore.getState().projectSessions['/proj']
    expect(proj._sessions['sid-old'].messages).toHaveLength(1)
    expect(proj._sessions['sid-old'].messages[0]).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: 'from-old' }],
    })
    expect(proj._sessions['sid-new'].messages).toHaveLength(1)
    expect(proj._sessions['sid-new'].messages[0]).toMatchObject({
      role: 'user',
    })
    expect(proj._sessions['sid-new'].messages[0].content).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'text', text: 'hello from new tile' })]),
    )
    expect(mockEnvSendSessionMessage).toHaveBeenCalledWith('local', expect.objectContaining({
      text: 'hello from new tile',
      sessionId: 'sid-new',
    }))
    // Active pointer may still be the old session — scoped send must not require it to have flipped first.
    expect(proj._activeSessionId).toBe('sid-old')
  })

  it('queues a scoped send onto the scoped session while the active session is streaming', async () => {
    seedTwoSessions('sid-old', 'sid-new', {
      scoped: {
        status: 'streaming',
        awaitingAssistantReply: true,
        sessionProvider: 'claude',
        preferredProvider: 'claude',
      },
    })

    await useChatStore.getState().sendMessage(
      'queued on new',
      undefined,
      undefined,
      undefined,
      { projectPath: '/proj', sessionId: 'sid-new' },
    )

    const proj = useChatStore.getState().projectSessions['/proj']
    expect(proj._sessions['sid-old'].queuedMessages).toHaveLength(0)
    expect(proj._sessions['sid-new'].queuedMessages).toHaveLength(1)
    expect(mockEnvSendSessionMessage).toHaveBeenCalledWith('local', expect.objectContaining({
      sessionId: 'sid-new',
      priority: 'next',
    }))
  })
})

describe('sendMessageImpl: IPC dispatch + rollback', () => {
  it('restores a host-invalid widget form and drops its rejected optimistic message', async () => {
    const schemaForm = parseSchemaForm({ type: 'object', properties: { note: { type: 'string' } } })
    const request = { requestId: 'invalid-form', toolName: 'superone_input_request', input: {}, allowAlwaysAllow: false,
      requestKind: 'input_request' as const, schemaForm,
      inputRequest: { title: 'Review', output: 'agent' as const, origin: { kind: 'widget' as const, messageId: 'widget' } },
    }
    seedProject('/proj', 'owner', { sessionProvider: 'claude', draftText: 'Keep my chat draft', pendingPermissions: [request] })
    mockEnvSendSessionMessage.mockRejectedValueOnce(new Error('IPC failed: [input_request:invalid] Choose a valid file'))
    await useChatStore.getState().sendInputRequest('invalid-form', { note: 'draft' })
    const session = getActiveSession('/proj')
    expect(session.pendingPermissions).toEqual([request])
    expect(session.messages).toEqual([])
    expect(session.queuedMessages).toEqual([])
    expect(session.awaitingAssistantReply).toBe(false)
    expect(session.draftText).toBe('Keep my chat draft')
  })

  it('keeps a permanently closed widget submission as a failed bubble without enabling replay', async () => {
    seedProject('/proj', 'owner', { sessionProvider: 'claude', pendingPermissions: [{
      requestId: 'closed', toolName: 'superone_input_request', input: {}, allowAlwaysAllow: false, requestKind: 'input_request',
      schemaForm: parseSchemaForm({ type: 'object', properties: { note: { type: 'string' } } }),
      inputRequest: { title: 'Review', output: 'agent', origin: { kind: 'widget', messageId: 'widget' } },
    }] })
    mockEnvSendSessionMessage.mockRejectedValueOnce(new Error('[input_request:already_resolved] Already answered'))
    await useChatStore.getState().sendInputRequest('closed', { note: 'draft' })
    const session = getActiveSession('/proj')
    expect(session.pendingPermissions).toEqual([])
    expect(session.messages[0].metadata?.sendFailure?.error).toContain('already_resolved')
    await useChatStore.getState().resendFailedMessage(session.messages[0].id)
    expect(mockEnvSendSessionMessage).toHaveBeenCalledTimes(1)
  })

  it('sends a widget form to its captured pane and replays its metadata without consuming the draft', async () => {
    const schemaForm = parseSchemaForm({ type: 'object', properties: { note: { type: 'string', title: 'Note' } } })
    seedProject('/proj', 'other', { draftText: 'Other pane draft' })
    const project = useChatStore.getState().projectSessions['/proj']
    useChatStore.setState({ projectSessions: { '/proj': { ...project, _sessions: {
      ...project._sessions,
      owner: { ...createDefaultPerSessionState(), sessionProvider: 'claude', draftText: 'Unsent composer draft',
        mentions: [{ kind: 'file', value: '/keep', displayName: 'keep' }],
        pendingPermissions: [{ requestId: 'widget-form', toolName: 'superone_input_request', input: {}, allowAlwaysAllow: false,
          requestKind: 'input_request', schemaForm,
          inputRequest: { title: 'Review', output: 'agent', origin: { kind: 'widget', messageId: 'widget-1' } },
        }],
      },
    } } } })
    mockEnvSendSessionMessage.mockRejectedValueOnce(new Error('network down'))
    await useChatStore.getState().sendInputRequest('widget-form', { note: 'First\nSecond' }, { projectPath: '/proj', sessionId: 'owner' })
    expect(mockEnvSendSessionMessage.mock.calls[0][0]).toBe('local')
    const firstRequest = sentTurn(0)
    expect(firstRequest).toMatchObject({ sessionId: 'owner', text: 'Review\nNote:\n  First\n  Second', inputRequest: { requestId: 'widget-form', values: { note: 'First\nSecond' } } })
    const owner = useChatStore.getState().projectSessions['/proj']._sessions.owner
    expect(owner.draftText).toBe('Unsent composer draft')
    expect(owner.mentions).toHaveLength(1)
    expect(owner.pendingPermissions).toHaveLength(0)
    expect(owner.messages[0].metadata?.sendFailure).toEqual({ error: 'network down' })
    expect(getActiveSession('/proj').draftText).toBe('Other pane draft')
    await useChatStore.getState().resendFailedMessage(owner.messages[0].id)
    expect(sentTurn(1)).toEqual(firstRequest)
    expect(useChatStore.getState().projectSessions['/proj']._sessions.owner.messages).toHaveLength(1)
    expect(await useChatStore.getState().sendInputRequest('widget-form', { note: 'duplicate' }, { projectPath: '/proj', sessionId: 'owner' })).toBe(false)
    expect(mockEnvSendSessionMessage).toHaveBeenCalledTimes(2)
  })

  it('sends the first Claude message when the draft session is not persisted yet', async () => {
    seedProject('/proj', 'draft-sid', {
      sessionProvider: 'claude',
      preferredProvider: 'claude',
    })
    // The host has not seen the draft yet, so activation answers nothing.
    mockActivateSession.mockResolvedValueOnce(undefined)

    await useChatStore.getState().sendMessage('first message')

    expect(mockEnvCreateSession).toHaveBeenCalledWith('local', expect.objectContaining({
      projectId: 'local-project-1',
      harnessId: 'claude',
      selections: { sessionId: 'draft-sid' },
    }))
    expect(mockActivateSession).toHaveBeenCalledWith('/proj', 'draft-sid', '/proj')
    expect(mockEnvSendSessionMessage).toHaveBeenCalledWith('local', expect.objectContaining({
      text: 'first message',
      sessionId: 'draft-sid',
      projectPath: '/proj',
      providerId: 'claude',
    }))
    expect(getActiveSession('/proj').hostSessionOwned).toBe(true)
  })

  it('sends the per-session OpenCode agent selection', async () => {
    seedProject('/proj', 'sid-opencode', {
      sessionProvider: 'opencode',
      preferredProvider: 'opencode',
      selectedModel: 'openai/gpt-5',
      openCodeAgentId: 'general',
    })

    await useChatStore.getState().sendMessage('hello')

    expect(mockEnvSendSessionMessage).toHaveBeenCalledWith('local', expect.objectContaining({
      providerId: 'opencode',
      model: 'openai/gpt-5',
      agent: 'general',
    }))
  })

  it('marks the bubble failed and stops waiting when sendMessage rejects', async () => {
    seedProject('/proj', 'sid-1')
    mockEnvSendSessionMessage.mockRejectedValueOnce(new Error("Error invoking remote method 'environment:send-session-message': Error: network down"))

    await useChatStore.getState().sendMessage('hello')

    const sess = getActiveSession('/proj')
    expect(sess.awaitingAssistantReply).toBe(false)
    expect(sess.messages).toHaveLength(1)
    expect(sess.messages[0].metadata?.sendFailure).toEqual({ error: 'network down' })
    expect(mockToastError).not.toHaveBeenCalled()
  })

  it('resends a failed message as it originally went out, under the same id', async () => {
    seedProject('/proj', 'sid-1')
    mockEnvSendSessionMessage.mockRejectedValueOnce(new Error('network down'))
    await useChatStore.getState().sendMessage('hello')
    const failedId = getActiveSession('/proj').messages[0].id
    const firstRequest = sentTurn(0)

    await useChatStore.getState().resendFailedMessage(failedId)

    expect(mockEnvSendSessionMessage).toHaveBeenCalledTimes(2)
    expect(mockEnvSendSessionMessage.mock.calls[1][0]).toBe('local')
    expect(sentTurn(1)).toEqual(firstRequest)
    const sess = getActiveSession('/proj')
    expect(sess.messages).toHaveLength(1)
    expect(sess.messages[0].metadata?.sendFailure).toBeUndefined()
    expect(sess.awaitingAssistantReply).toBe(true)
  })

  it('resends a failure the host recorded from the transcript row, after a reload dropped the replay', async () => {
    const image = { id: 'img', name: 'a.png', mimeType: 'image/png', base64: 'AAAA' }
    const content = [{ type: 'image' as const, name: 'a.png' }, { type: 'text' as const, text: 'hello' }]
    seedProject('/proj', 'sid-1', { messages: [{
      id: 'u1', role: 'user', status: 'complete', createdAt: '', providerId: 'local', content, attachments: [image],
      metadata: { sendFailure: { error: 'spawn claude ENOENT' } },
    }] })

    await useChatStore.getState().resendFailedMessage('u1')

    expect(mockEnvSendSessionMessage).toHaveBeenCalledWith('local', expect.objectContaining({
      clientMessageId: 'u1', text: 'hello', userMessageContent: content, images: [image], sessionId: 'sid-1', projectPath: '/proj', providerId: 'claude',
    }))
    // The row came from the host: the session exists there, and this is not its first turn.
    expect(mockEnvCreateSession).not.toHaveBeenCalled()
    expect(sentTurn()).not.toHaveProperty('permissionMode')
    const sess = getActiveSession('/proj')
    expect(sess.messages.map((m) => m.id)).toEqual(['u1'])
    expect(sess.messages[0].metadata?.sendFailure).toBeUndefined()
    expect(sess.awaitingAssistantReply).toBe(true)
  })

  it('settles a stale Resend the host already took without waiting for a reply', async () => {
    seedProject('/proj', 'sid-1', { messages: [{
      id: 'u1', role: 'user', status: 'complete', createdAt: '', providerId: 'local',
      content: [{ type: 'text', text: 'hello' }], metadata: { sendFailure: { error: 'spawn claude ENOENT' } },
    }] })
    mockEnvSendSessionMessage.mockResolvedValueOnce({ duplicate: true })

    await useChatStore.getState().resendFailedMessage('u1')

    const sess = getActiveSession('/proj')
    expect(sess.messages[0].metadata?.sendFailure).toBeUndefined()
    expect(sess.awaitingAssistantReply).toBe(false)
  })

  it('resends a remote row through the environment gateway, never local IPC, after a reload', async () => {
    const remotePath = 'remote:env-1:/work/app'
    const image = { id: 'img', name: 'a.png', mimeType: 'image/png', base64: 'AAAA' }
    seedProject(remotePath, 'node-sid-1', { sessionProvider: 'claude', messages: [{
      id: 'u1', role: 'user', status: 'complete', createdAt: '', providerId: 'claude',
      content: [{ type: 'image', name: 'a.png' }, { type: 'text', text: 'hello' }], attachments: [image],
      metadata: { sendFailure: { error: 'not connected' } },
    }] })
    mockEnvSendSessionMessage.mockResolvedValueOnce({ sessionId: 'node-sid-1', status: 'idle', harnessId: 'claude', transcript: [] })

    await useChatStore.getState().resendFailedMessage('u1', { projectPath: remotePath, sessionId: 'node-sid-1' })

    expect(mockEnvSendSessionMessage).toHaveBeenCalledTimes(1)
    expect(mockEnvSendSessionMessage).toHaveBeenCalledWith('env-1', expect.objectContaining({
      sessionId: 'node-sid-1', clientMessageId: 'u1', text: 'hello', projectPath: remotePath, providerId: 'claude',
      images: [{ id: 'img', name: 'a.png', mimeType: 'image/png', base64: 'AAAA' }],
    }))
    expect(getActiveSession(remotePath).messages[0].metadata?.sendFailure).toBeUndefined()
  })

  it('edit pulls a failed message back into the composer and forgets its replay', async () => {
    seedProject('/proj', 'sid-1', { draftText: 'typed since' })
    mockEnvSendSessionMessage.mockRejectedValueOnce(new Error('network down'))
    await useChatStore.getState().sendMessage('hello')
    const failedId = getActiveSession('/proj').messages[0].id
    useChatStore.getState().setDraftText('typed since')

    useChatStore.getState().editFailedMessage(failedId)
    await useChatStore.getState().resendFailedMessage(failedId)

    const sess = getActiveSession('/proj')
    expect(sess.messages).toHaveLength(0)
    expect(sess.draftText).toBe('hello\ntyped since')
    expect(mockEnvSendSessionMessage).toHaveBeenCalledTimes(1)
  })

  it('appends user message and sets awaitingAssistantReply on normal send', async () => {
    seedProject('/proj', 'sid-1')

    await useChatStore.getState().sendMessage('hello there')

    const sess = getActiveSession('/proj')
    expect(sess.messages).toHaveLength(1)
    expect(sess.messages[0].role).toBe('user')
    expect(sess.awaitingAssistantReply).toBe(true)
    expect(mockEnvSendSessionMessage).toHaveBeenCalledWith('local', expect.objectContaining({ text: 'hello there' }))
  })

  it('marks Cursor sessions streaming before send IPC returns', async () => {
    seedProject('/proj', 'sid-1', {
      sessionProvider: 'cursor',
      preferredProvider: 'cursor',
    })
    let seenWhileSending: { awaitingAssistantReply: boolean; status: string } | null = null
    mockEnvSendSessionMessage.mockImplementationOnce(async () => {
      const sess = getActiveSession('/proj')
      seenWhileSending = { awaitingAssistantReply: sess.awaitingAssistantReply, status: sess.status }
      return null
    })

    await useChatStore.getState().sendMessage('hello cursor')

    expect(seenWhileSending).toEqual({ awaitingAssistantReply: true, status: 'streaming' })
    expect(sentTurn()).toMatchObject({ providerId: 'cursor', modelParams: {} })
  })
})

describe('sendMessageImpl: queued send (streaming)', () => {
  it.each(['claude', 'codex', 'acp-grok', 'opencode'] as const)('keeps a remote %s follow-up queued until the host consumes it', async provider => {
    const path = 'remote:env-1:/work/app'
    seedProject(path, 'live', { sessionProvider: provider, preferredProvider: provider,
      hostSessionOwned: true, status: 'streaming', awaitingAssistantReply: false })
    mockEnvGetSession.mockResolvedValueOnce({ sessionId: 'live', harnessId: provider, status: 'streaming' })
    mockEnvSendSessionMessage.mockResolvedValueOnce({ sessionId: 'live', harnessId: provider, status: 'streaming' })
    await useChatStore.getState().sendMessage('follow-up')
    const queued = getActiveSession(path).queuedMessages
    expect(queued).toHaveLength(1)
    expect(getActiveSession(path).messages).toEqual([])
    expect(getActiveSession(path).awaitingAssistantReply).toBe(false)
    expect(sentTurn()).toMatchObject({ priority: 'next' })
    const dispatch = (event: AgentEvent) => useChatStore.getState().handleAgentEvent({ ...event, projectPath: path, sessionId: 'live' })
    dispatch({ type: 'queued_messages_changed', messages: queued })
    expect(getActiveSession(path).messages).toEqual([])
    dispatch({ type: 'queued_message_consumed', clientMessageId: queued[0].id })
    dispatch({ type: 'user_message_appended', message: queued[0] })
    expect(getActiveSession(path).queuedMessages).toEqual([])
    expect(getActiveSession(path).messages.map(message => message.id)).toEqual([queued[0].id])
    expect(getActiveSession(path).awaitingAssistantReply).toBe(true)
  })

  it('moves a queued send that failed into the transcript with its failure', async () => {
    seedProject('/proj', 'sid-1', {
      status: 'streaming',
      awaitingAssistantReply: true,
      sessionProvider: 'claude',
      preferredProvider: 'claude',
    })
    mockEnvSendSessionMessage.mockRejectedValueOnce(new Error('boom'))

    await useChatStore.getState().sendMessage('queued one')

    expect(mockEnvSendSessionMessage).toHaveBeenCalledWith('local', expect.objectContaining({ priority: 'next' }))
    const sess = getActiveSession('/proj')
    // The running turn still owns the reply indicator.
    expect(sess.awaitingAssistantReply).toBe(true)
    expect(sess.queuedMessages).toHaveLength(0)
    expect(sess.messages).toHaveLength(1)
    expect(sess.messages[0].metadata?.sendFailure).toEqual({ error: 'boom' })
  })

  it('routes a normal Codex mid-stream send through the durable queue', async () => {
    seedProject('/proj', 'sid-1', {
      status: 'streaming',
      awaitingAssistantReply: true,
      sessionProvider: 'codex',
      preferredProvider: 'codex',
      selectedCodexModel: 'gpt-5.6',
      selectedCodexReasoningEffort: 'max',
      selectedCodexPermissionPreset: 'auto-review',
      _providerSessionId: 'thread-1',
    })
    useChatStore.setState((state) => ({
      projectSessions: {
        ...state.projectSessions,
        '/proj': {
          ...state.projectSessions['/proj'],
          codexModels: [{
            id: 'gpt-5.6',
            name: 'GPT-5.6',
            description: '',
            supportedReasoningEfforts: [{ value: 'max', description: '' }],
          }],
        },
      },
    }))

    await useChatStore.getState().sendMessage('queued codex')

    expect(mockEnvSendSessionMessage).toHaveBeenCalledWith('local', expect.objectContaining({
      providerId: 'codex',
      text: 'queued codex',
      model: 'gpt-5.6',
      effort: 'max',
      priority: 'next',
      turnKind: 'run',
      permissionPreset: 'auto-review',
      threadId: 'thread-1',
    }))
    expect(getActiveSession('/proj').queuedMessages).toHaveLength(1)
  })

  it('reuses caller-supplied clientMessageId for queued sends', async () => {
    seedProject('/proj', 'sid-1', {
      status: 'streaming',
      awaitingAssistantReply: true,
      sessionProvider: 'claude',
      preferredProvider: 'claude',
    })

    await useChatStore.getState().sendMessage('queued with id', undefined, undefined, undefined, undefined, { clientMessageId: 'user_custom_1' })

    expect(getActiveSession('/proj').queuedMessages.map((m) => m.id)).toEqual(['user_custom_1'])
    expect(mockEnvSendSessionMessage).toHaveBeenCalledWith('local', expect.objectContaining({
      clientMessageId: 'user_custom_1',
      priority: 'next',
    }))
  })

  it('sends the displayed Codex default model and effort when they were not manually chosen', async () => {
    seedProject('/proj', 'sid-1', {
      sessionProvider: 'codex',
      preferredProvider: 'codex',
      selectedCodexModel: 'gpt-5.6',
      selectedCodexReasoningEffort: 'xhigh',
      codexModelUserChosen: false,
      codexReasoningEffortUserChosen: false,
    })
    useChatStore.setState((state) => ({
      projectSessions: {
        ...state.projectSessions,
        '/proj': {
          ...state.projectSessions['/proj'],
          codexModels: [{
            id: 'gpt-5.6',
            name: 'GPT-5.6',
            description: '',
            supportedReasoningEfforts: [{ value: 'xhigh', description: 'Extra High' }],
          }],
        },
      },
    }))

    await useChatStore.getState().sendMessage('use configured default')

    expect(sentTurn()).toMatchObject({ model: 'gpt-5.6', effort: 'xhigh' })
  })

  it('sends an explicit Codex model when the user chose it', async () => {
    seedProject('/proj', 'sid-1', {
      status: 'streaming',
      awaitingAssistantReply: true,
      sessionProvider: 'codex',
      preferredProvider: 'codex',
      selectedCodexModel: 'gpt-5.6',
      codexModelUserChosen: true,
      selectedCodexReasoningEffort: 'max',
      codexReasoningEffortUserChosen: true,
      _providerSessionId: 'thread-1',
    })
    useChatStore.setState((state) => ({
      projectSessions: {
        ...state.projectSessions,
        '/proj': {
          ...state.projectSessions['/proj'],
          codexModels: [{
            id: 'gpt-5.6',
            name: 'GPT-5.6',
            description: '',
            supportedReasoningEfforts: [{ value: 'max', description: '' }],
          }],
        },
      },
    }))

    await useChatStore.getState().sendMessage('explicit model')

    expect(mockEnvSendSessionMessage).toHaveBeenCalledWith('local', expect.objectContaining({
      providerId: 'codex',
      model: 'gpt-5.6',
      effort: 'max',
    }))
  })
})

describe('sendMessageImpl: miniapp tool reminder', () => {
  const excalidrawApp = {
    id: 'excalidraw',
    manifest: {
      name: 'Excalidraw',
      tools: [
        { name: 'read_scene', description: 'Read the current canvas state' },
        { name: 'clear_canvas', description: 'Clear all elements from the canvas' },
      ],
    },
  }

  it('points codex at miniapp_call with tool names for the mentioned app', async () => {
    mockMiniApps.push(excalidrawApp)
    seedProject('/proj', 'sid-1', {
      preferredProvider: 'codex',
      sessionProvider: 'codex',
      mentions: [{ kind: 'miniapp', value: 'excalidraw', displayName: 'Excalidraw' }],
    })

    await useChatStore.getState().sendMessage('@Excalidraw redraw it')

    const finalContent = sentText()
    expect(finalContent).toContain('mcp__superone.miniapp_call')
    expect(finalContent).toContain('appId="excalidraw"')
    expect(finalContent).toContain('read_scene')
    expect(finalContent).toContain('clear_canvas')
    expect(finalContent).not.toContain('mcp__superone.excalidraw__')
    expect(finalContent).not.toContain('Read the current canvas state')
  })

  it('points claude at miniapp_call with appId for the mentioned app', async () => {
    mockMiniApps.push(excalidrawApp)
    seedProject('/proj', 'sid-1', {
      mentions: [{ kind: 'miniapp', value: 'excalidraw', displayName: 'Excalidraw' }],
    })

    await useChatStore.getState().sendMessage('@Excalidraw redraw it')

    const content = sentText()
    expect(content).toContain('mcp__superone__miniapp_call')
    expect(content).toContain('appId="excalidraw"')
    expect(content).toContain('miniapp_list')
    expect(content).not.toContain('mcp__superone__excalidraw__read_scene')
  })
})

it('grants a remote desktop app only on the session host before sending', async () => {
  const previous = window.app.grantComputerUseSessionApps
  const localGrant = vi.fn()
  window.app.grantComputerUseSessionApps = localGrant
  try {
    seedProject('remote:env-1:/work/app', 'sid-1', {
      mentions: [{ kind: 'desktop-app', value: 'com.node.Editor', displayName: 'Node editor' }],
    })
    mockEnvCallSession.mockResolvedValueOnce({ miniappIds: [], desktopAppsGranted: true })
    await useChatStore.getState().sendMessage('use the editor')
    expect(mockEnvCallSession).toHaveBeenCalledWith('env-1', 'node-sid-1', 'session.authorizeMentionApps', {
      miniappIds: [], desktopApps: [{ app: 'Node editor', bundleId: 'com.node.Editor' }],
    })
    expect(localGrant).not.toHaveBeenCalled()
    expect(sentText()).toContain('<superone-desktop-app-reminder>')
    expect(sentText()).not.toContain('<superone-chrome-browser-reminder>')
  } finally { window.app.grantComputerUseSessionApps = previous }
})

it('drives a mentioned Chromium browser with browser tools when the extension is connected', async () => {
  const previousGrant = window.app.grantComputerUseSessionApps
  const previousStatus = window.app.getChromeBridgeStatus
  const localGrant = vi.fn().mockResolvedValue(true)
  window.app.grantComputerUseSessionApps = localGrant
  window.app.getChromeBridgeStatus = vi.fn().mockResolvedValue({ connected: true, browsers: ['chrome'], extensionDir: '/ext' })
  try {
    seedProject('/proj', 'sid-1', {
      mentions: [
        { kind: 'desktop-app', value: 'com.google.Chrome', displayName: 'Google Chrome' },
        { kind: 'desktop-app', value: 'com.apple.Notes', displayName: 'Notes' },
      ],
    })
    await useChatStore.getState().sendMessage('check the page')
    expect(localGrant).toHaveBeenCalledWith('sid-1', [{ app: 'Notes', bundleId: 'com.apple.Notes' }])
    const text = sentText()
    const chromeReminder = text.slice(text.indexOf('<superone-chrome-browser-reminder>'), text.indexOf('</superone-chrome-browser-reminder>'))
    const computerReminder = text.slice(text.indexOf('<superone-desktop-app-reminder>'), text.indexOf('</superone-desktop-app-reminder>'))
    expect(chromeReminder).toContain('com.google.Chrome')
    expect(chromeReminder).not.toContain('com.apple.Notes')
    expect(computerReminder).toContain('com.apple.Notes')
    expect(computerReminder).not.toContain('com.google.Chrome')
  } finally {
    window.app.grantComputerUseSessionApps = previousGrant
    window.app.getChromeBridgeStatus = previousStatus
  }
})

it('keeps a Chromium browser on Computer Use when a different browser extension is connected', async () => {
  const previousGrant = window.app.grantComputerUseSessionApps
  const previousStatus = window.app.getChromeBridgeStatus
  const localGrant = vi.fn().mockResolvedValue(true)
  window.app.grantComputerUseSessionApps = localGrant
  window.app.getChromeBridgeStatus = vi.fn().mockResolvedValue({ connected: true, browsers: ['edge'], extensionDir: '/ext' })
  try {
    seedProject('/proj', 'sid-1', {
      mentions: [{ kind: 'desktop-app', value: 'com.google.Chrome', displayName: 'Google Chrome' }],
    })
    await useChatStore.getState().sendMessage('click the toolbar')
    expect(localGrant).toHaveBeenCalledWith('sid-1', [{ app: 'Google Chrome', bundleId: 'com.google.Chrome' }])
    expect(sentText()).toContain('<superone-desktop-app-reminder>')
    expect(sentText()).not.toContain('<superone-chrome-browser-reminder>')
  } finally {
    window.app.grantComputerUseSessionApps = previousGrant
    window.app.getChromeBridgeStatus = previousStatus
  }
})

it('keeps Chromium browsers on Computer Use when the extension is disconnected', async () => {
  const previousGrant = window.app.grantComputerUseSessionApps
  const previousStatus = window.app.getChromeBridgeStatus
  const localGrant = vi.fn().mockResolvedValue(true)
  window.app.grantComputerUseSessionApps = localGrant
  window.app.getChromeBridgeStatus = vi.fn().mockResolvedValue({ connected: false, browsers: [], extensionDir: '/ext' })
  try {
    seedProject('/proj', 'sid-1', {
      mentions: [{ kind: 'desktop-app', value: 'com.google.Chrome', displayName: 'Google Chrome' }],
    })
    await useChatStore.getState().sendMessage('click the toolbar')
    expect(localGrant).toHaveBeenCalledWith('sid-1', [{ app: 'Google Chrome', bundleId: 'com.google.Chrome' }])
    expect(sentText()).toContain('<superone-desktop-app-reminder>')
    expect(sentText()).not.toContain('<superone-chrome-browser-reminder>')
  } finally {
    window.app.grantComputerUseSessionApps = previousGrant
    window.app.getChromeBridgeStatus = previousStatus
  }
})

it('uses the session host classification for a remote Chromium mention', async () => {
  const previous = window.app.grantComputerUseSessionApps
  window.app.grantComputerUseSessionApps = vi.fn()
  try {
    seedProject('remote:env-1:/work/app', 'sid-1', {
      mentions: [{ kind: 'desktop-app', value: 'company.thebrowser.Browser', displayName: 'Arc' }],
    })
    mockEnvCallSession.mockResolvedValueOnce({
      miniappIds: [],
      desktopAppsGranted: false,
      chromeBrowserBundleIds: ['company.thebrowser.Browser'],
    })
    await useChatStore.getState().sendMessage('open the docs')
    expect(window.app.grantComputerUseSessionApps).not.toHaveBeenCalled()
    expect(sentText()).toContain('<superone-chrome-browser-reminder>')
    expect(sentText()).not.toContain('<superone-desktop-app-reminder>')
  } finally { window.app.grantComputerUseSessionApps = previous }
})

describe('sendMessageImpl: @agent reminder', () => {
  it('pins the mentioned agent id and tells the model not to look it up', async () => {
    seedProject('/proj', 'sid-1', {
      mentions: [{ kind: 'agent-profile', value: 'codex-base', displayName: 'Codex' }],
    })

    await useChatStore.getState().sendMessage(
      '<superone-agent><name>Codex</name><ref>codex-base</ref></superone-agent> review this',
    )

    const content = sentText()
    expect(content).toContain('<superone-agent-reminder>')
    expect(content).toContain('- "Codex" → agentId "codex-base"')
    expect(content).toContain('do NOT call session_collab_list_agents')
    expect(content).toContain('session_collab_request')
  })

  it('passes the providerId, not the ACP-qualified ref, as agentId', async () => {
    seedProject('/proj', 'sid-1', {
      mentions: [{ kind: 'agent-profile', value: 'acp-grok:grok-build', displayName: 'Grok' }],
    })

    await useChatStore.getState().sendMessage(
      '<superone-agent><name>Grok</name><ref>acp-grok:grok-build</ref></superone-agent> help',
    )

    const content = sentText()
    expect(content).toContain('- "Grok" → agentId "acp-grok"')
    expect(content).not.toContain('agentId "acp-grok:grok-build"')
  })

  it('adds no reminder when no agent was mentioned', async () => {
    seedProject('/proj', 'sid-1', { mentions: [] })
    await useChatStore.getState().sendMessage('just a message')
    const content = sentText()
    expect(content).not.toContain('superone-agent-reminder')
  })
})

describe('sendMessageImpl: continuesFrom reminder', () => {
  it.each(['/proj', 'remote:conn-1:/work/app'])('omits environmentId for %s so handoffs read from the calling host', async (projectPath) => {
    seedProject(projectPath, 'sid-1', { continuesFrom: 'prev-1' })

    await useChatStore.getState().sendMessage('continue here')

    const content = sentText()
    expect(content).toContain('<superone-session-reminder>')
    expect(content).toContain('- "prev-1" (sessionId: prev-1)')
    expect(content).not.toContain('environmentId:')
  })
})

describe('sendMessageImpl: built-in capability reminder', () => {
  it('injects English-only intent + Claude tool prefix even when chips were localized', async () => {
    seedProject('/proj', 'sid-1', {
      mentions: [
        { kind: 'browser', value: 'browser', displayName: 'Super浏览器' },
        { kind: 'computer', value: 'computer', displayName: '控制电脑' },
        { kind: 'widget', value: 'widget', displayName: '小组件' },
      ],
    })

    await useChatStore.getState().sendMessage(
      '<superone-capability><name>Super浏览器</name><id>browser</id></superone-capability> use these',
    )

    const content = sentText()
    expect(content).toContain('<superone-capability-reminder>')
    expect(content).toContain('tools start with "mcp__superone__browser_"')
    expect(content).toContain('tools start with "mcp__superone__computer_"')
    expect(content).toContain('tools start with "mcp__superone__widget_"')
    expect(content).toContain('"Super Browser"')
    expect(content).toContain('"Computer Use"')
    expect(content).toContain('"Widget"')
    expect(content).toContain('<name>Super Browser</name>')
    expect(content).not.toContain('Super浏览器')
    expect(content).not.toContain('控制电脑')
    expect(content).not.toContain('小组件')
    expect(content).not.toContain('调试')
    expect(content).toContain('automate the built-in browser')
    expect(content).toContain('control the desktop UI')
    expect(content).toContain('render SVG, diagrams, charts')
  })

  it('adds no capability reminder for a retired debug mention', async () => {
    seedProject('/proj', 'sid-1', {
      mentions: [{ kind: 'debug', value: 'debug', displayName: 'Debug' }],
    })
    await useChatStore.getState().sendMessage(
      '<superone-capability><name>Debug</name><id>debug</id></superone-capability> this crashed',
    )
    const content = sentText()
    expect(content).not.toContain('superone-capability-reminder')
    expect(content).not.toContain('read_manual')
  })

  it('uses Codex-style tool prefixes (dot after server) for codex', async () => {
    seedProject('/proj', 'sid-1', {
      preferredProvider: 'codex',
      sessionProvider: 'codex',
      mentions: [{ kind: 'browser', value: 'browser', displayName: 'Super Browser' }],
    })

    await useChatStore.getState().sendMessage('browse it')

    const finalContent = sentText()
    expect(finalContent).toContain('tools start with "mcp__superone.browser_"')
    expect(finalContent).not.toContain('mcp__superone__browser_')
  })

  it('dedupes repeated capability kinds in the reminder', async () => {
    seedProject('/proj', 'sid-1', {
      mentions: [
        { kind: 'browser', value: 'browser', displayName: 'Super Browser' },
        { kind: 'browser', value: 'browser', displayName: 'Super Browser' },
      ],
    })

    await useChatStore.getState().sendMessage('twice')

    const content = sentText()
    const matches = content.match(/mcp__superone__browser_/g) ?? []
    expect(matches).toHaveLength(1)
  })
})

describe('sendMessageImpl: miniapp authorize', () => {
  it.each((['claude', 'codex', 'acp-grok'] as const).flatMap(provider =>
    ['/proj', 'remote:env-1:/work/app'].map(projectPath => ({ provider, projectPath })),
  ))('advertises only confirmed mini-app grants for $provider on $projectPath', async ({ provider, projectPath }) => {
    seedProject(projectPath, 'sid-1', {
      preferredProvider: provider, sessionProvider: provider,
      mentions: [
        { kind: 'miniapp', value: 'granted', displayName: 'Granted App' },
        { kind: 'miniapp', value: 'missing', displayName: 'Missing App' },
      ],
    })
    if (projectPath.startsWith('remote:')) {
      mockEnvCallSession.mockResolvedValueOnce({ miniappIds: ['granted'], desktopAppsGranted: false })
    } else mockMiniAppAuthorize.mockResolvedValueOnce(['granted'])
    await useChatStore.getState().sendMessage('use mentioned apps')
    if (projectPath.startsWith('remote:')) {
      expect(mockMiniAppAuthorize).not.toHaveBeenCalled()
      expect(mockEnvCallSession).toHaveBeenCalledWith('env-1', 'node-sid-1', 'session.authorizeMentionApps', {
        miniappIds: ['granted', 'missing'], desktopApps: [],
      })
    }
    expect(sentText()).toContain('appId="granted"')
    expect(sentText()).not.toContain('appId="missing"')
  })

  it('adds no authorization reminder when no mini-app was granted', async () => {
    seedProject('/proj', 'sid-1', { mentions: [{ kind: 'miniapp', value: 'missing', displayName: 'Missing App' }] })
    mockMiniAppAuthorize.mockResolvedValueOnce([])
    await useChatStore.getState().sendMessage('use miniapp')
    expect(sentText()).not.toContain('<superone-miniapp-reminder>')
  })

  it('does not abort the send when miniapp authorize rejects', async () => {
    seedProject('/proj', 'sid-1', {
      mentions: [{ kind: 'miniapp', value: 'app-a', displayName: 'App A' }],
    })
    mockMiniAppAuthorize.mockRejectedValueOnce(new Error('auth nope'))

    await useChatStore.getState().sendMessage('use miniapp')

    expect(mockMiniAppAuthorize).toHaveBeenCalledWith(['app-a'], '/proj', 'sid-1')
    expect(mockEnvSendSessionMessage).toHaveBeenCalledTimes(1)
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('miniapp authorize failed'), expect.any(Error))
  })

  it('authorizes the empty draft in place on the first Codex turn (same SuperOne sid)', async () => {
    // Empty drafts promote to Codex without minting a new sid. Authorize must
    // still run against that live id — not skip because the snapshot was stale.
    seedProject('/proj', 'sid-1', {
      preferredProvider: 'codex',
      sessionProvider: undefined,
      mentions: [{ kind: 'miniapp', value: 'excalidraw', displayName: 'Excalidraw' }],
    })

    await useChatStore.getState().sendMessage('@Excalidraw draw a cube')

    expect(mockMiniAppAuthorize).toHaveBeenCalledTimes(1)
    const [appIds, proj, sid] = mockMiniAppAuthorize.mock.calls[0]
    expect(appIds).toEqual(['excalidraw'])
    expect(proj).toBe('/proj')
    expect(sid).toBe('sid-1')
    expect(useChatStore.getState().projectSessions['/proj']._activeSessionId).toBe('sid-1')
    expect(useChatStore.getState().projectSessions['/proj']._sessions['sid-1'].sessionProvider).toBe('codex')
  })

  it('passes acp-antigravity agentId when @Antigravity is mentioned inside Grok', async () => {
    seedProject('/proj', 'sid-1', {
      preferredProvider: 'acp-grok',
      sessionProvider: 'acp-grok',
      acpAgentId: 'grok-build',
      mentions: [
        { kind: 'agent-profile', value: 'acp-antigravity:antigravity', displayName: 'Antigravity' },
      ],
    })

    await useChatStore.getState().sendMessage('ask @antigravity to review')

    expect(sentText()).toContain('- "Antigravity" → agentId "acp-antigravity"')
  })

  it.each([
    { effort: 'ultra' as const, mode: 'codex-ultra' as const },
    { effort: 'persistent' as const, mode: 'codex-persistent' as const },
  ])('lights $mode only for the first turn after selection, stays off on turn 2, and restores arming on failure', async ({ effort, mode }) => {
    seedProject('/proj', 'sid-1', {
      preferredProvider: 'codex',
      sessionProvider: 'codex',
      selectedCodexModel: 'gpt-6.3-astra',
    })
    useChatStore.setState((state) => ({
      projectSessions: {
        ...state.projectSessions,
        '/proj': {
          ...state.projectSessions['/proj'],
          codexModels: [{
            id: 'gpt-6.3-astra',
            name: 'GPT-6.3 Astra',
            description: '',
            defaultReasoningEffort: 'high',
            supportedReasoningEfforts: [
              { value: 'high', description: '' },
              { value: 'ultra', description: '' },
              { value: 'persistent', description: '' },
            ],
          }],
        },
      },
    }))

    useChatStore.getState().setSelectedCodexReasoningEffort(effort)
    expect(getActiveSession('/proj')).toMatchObject({ selectedCodexReasoningEffort: effort, composerBorderArmed: mode })

    await useChatStore.getState().sendMessage('turn 1')
    expect(getActiveSession('/proj')).toMatchObject({ awaitingAssistantReply: true, composerBorderTurn: mode, composerBorderArmed: null })

    useChatStore.setState((state) => ({
      projectSessions: {
        ...state.projectSessions,
        '/proj': {
          ...state.projectSessions['/proj'],
          _sessions: {
            'sid-1': { ...state.projectSessions['/proj']._sessions['sid-1'], status: 'idle', awaitingAssistantReply: false, composerBorderTurn: null },
          },
        },
      },
    }))
    await useChatStore.getState().sendMessage('turn 2')
    expect(getActiveSession('/proj')).toMatchObject({ awaitingAssistantReply: true, composerBorderTurn: null, composerBorderArmed: null })

    useChatStore.getState().setSelectedCodexReasoningEffort(effort)
    mockEnvSendSessionMessage.mockRejectedValueOnce(new Error('offline'))
    await useChatStore.getState().sendMessage('fail turn').catch(() => {})
    expect(getActiveSession('/proj')).toMatchObject({ awaitingAssistantReply: false, composerBorderTurn: null, composerBorderArmed: mode })
  })

  it('lights Claude Ultracode border only for the first turn after toggling on, stays off on turn 2, and restores arming on failure', async () => {
    seedProject('/proj', 'sid-1', {
      preferredProvider: 'claude',
      sessionProvider: 'claude',
    })

    useChatStore.getState().setUltracode(true)
    expect(getActiveSession('/proj')).toMatchObject({ ultracode: true, composerBorderArmed: 'ultracode' })

    await useChatStore.getState().sendMessage('turn 1')
    expect(getActiveSession('/proj')).toMatchObject({ awaitingAssistantReply: true, composerBorderTurn: 'ultracode', composerBorderArmed: null })

    useChatStore.setState((state) => ({
      projectSessions: {
        ...state.projectSessions,
        '/proj': {
          ...state.projectSessions['/proj'],
          _sessions: {
            'sid-1': { ...state.projectSessions['/proj']._sessions['sid-1'], status: 'idle', awaitingAssistantReply: false, composerBorderTurn: null },
          },
        },
      },
    }))
    await useChatStore.getState().sendMessage('turn 2')
    expect(getActiveSession('/proj')).toMatchObject({ awaitingAssistantReply: true, composerBorderTurn: null, composerBorderArmed: null })

    useChatStore.getState().setUltracode(true)
    mockEnvSendSessionMessage.mockRejectedValueOnce(new Error('offline'))
    await useChatStore.getState().sendMessage('fail turn').catch(() => {})
    expect(getActiveSession('/proj')).toMatchObject({ awaitingAssistantReply: false, composerBorderTurn: null, composerBorderArmed: 'ultracode' })
  })
})
