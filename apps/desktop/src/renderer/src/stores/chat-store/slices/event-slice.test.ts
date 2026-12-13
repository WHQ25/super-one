import { sessionControlLeaseFixture } from '../session-control.test-fixtures'
/** @vitest-environment jsdom */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'
import { useDraftsStore } from '../../drafts'
import { _resetDraftSessionMap, claimDraftForSession, promoteDraftIfUnsent } from '../helpers/draft-promote'

const mockLocalStorage = {
  getItem: vi.fn().mockReturnValue(null),
  setItem: vi.fn(),
  removeItem: vi.fn(),
  clear: vi.fn(),
}

const { mockSetActiveWorktree } = vi.hoisted(() => ({ mockSetActiveWorktree: vi.fn() }))
vi.mock('../../app', () => ({
  useAppStore: {
    getState: () => ({
      getWorktreeState: () => ({}),
      setActiveWorktree: mockSetActiveWorktree,
      clearWorktree: vi.fn().mockResolvedValue(undefined),
      clearWorktreeMirror: vi.fn(),
    }),
  },
}))

const mockGetLiveSnapshots = vi.fn()
const mockTrace = vi.fn()

const mockLoadStoredSession = vi.fn().mockResolvedValue(null)
vi.mock('@/lib/session-client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/session-client')>(),
  loadStoredSession: (...args: Parameters<typeof import('@/lib/session-client').loadStoredSession>) => mockLoadStoredSession(...args),
}))

const mockWindowAgent = {
  getLiveSnapshots: mockGetLiveSnapshots,
  parkSession: vi.fn().mockResolvedValue(undefined),
  activateSession: vi.fn().mockResolvedValue(undefined),
  sendMessage: vi.fn().mockResolvedValue(undefined),
  prewarm: vi.fn().mockResolvedValue(undefined),
  watchBashOutput: vi.fn(),
  unwatchBashOutput: vi.fn(),
}

const mockWindowApp = {
  trace: mockTrace,
  saveSessionState: vi.fn().mockResolvedValue(undefined),
  listSessionsForFolder: vi.fn().mockResolvedValue([]),
  codexListModels: vi.fn().mockResolvedValue([]),
  watchBashOutput: vi.fn(),
  unwatchBashOutput: vi.fn(),
  getAppSettings: vi.fn().mockResolvedValue({
    analyticsEnabled: true,
    agentPreference: {
      claude: { defaultModel: '', defaultEffort: '', defaultPermissionMode: '', defaultSandboxMode: '' },
      codex: { defaultModel: '', defaultReasoningEffort: '', defaultPermissionPreset: '' },
    },
  }),
}

const eventTarget = new EventTarget()
vi.stubGlobal('window', {
  agent: mockWindowAgent,
  app: mockWindowApp,
  localStorage: mockLocalStorage,
  dispatchEvent: (e: Event) => eventTarget.dispatchEvent(e),
  addEventListener: (t: string, h: EventListenerOrEventListenerObject) => eventTarget.addEventListener(t, h),
  removeEventListener: (t: string, h: EventListenerOrEventListenerObject) => eventTarget.removeEventListener(t, h),
})
vi.stubGlobal('localStorage', mockLocalStorage)

const { useChatStore, createDefaultPerSessionState, createDefaultProjectState } = await import('../../chat')

function makeMessage(id: string, role: 'user' | 'assistant'): ChatMessage {
  return {
    id,
    role,
    status: role === 'assistant' ? 'streaming' : 'complete',
    content: [],
    createdAt: '',
    providerId: 'claude',
  }
}

function resetStore() {
  useChatStore.setState({
    projectSessions: {},
    activeProject: null,
    remoteSessions: {},
    mountedSessions: {},
    _previousFocusedSession: null,
    agentTitles: {},
    _bashOutputs: {},
  })
}

beforeEach(() => {
  resetStore()
  _resetDraftSessionMap()
  useDraftsStore.setState({ byConnection: {}, discardedIds: {} })
  mockGetLiveSnapshots.mockReset()
  mockTrace.mockReset()
  vi.clearAllMocks()
})

describe('submitted goal draft', () => {
  it('consumes the goal draft after switching away even when an earlier autosave is still in flight', async () => {
    const deleteDraft = vi.fn().mockResolvedValue(undefined)
    let finishSave!: (draft: import('@superone/shared/environment').DraftListEntry) => void
    const upsertDraft = vi.fn(() => new Promise<import('@superone/shared/environment').DraftListEntry>((resolve) => { finishSave = resolve }))
    window.environment = { ...window.environment, deleteDraft, upsertDraft }
    const project = createDefaultProjectState()
    project._activeSessionId = 'other'
    project._sessions = {
      origin: { ...createDefaultPerSessionState(), preferredProvider: 'codex', sessionProvider: 'codex', draftId: 'goal-draft', _historyHydrated: true },
      other: { ...createDefaultPerSessionState(), draftText: 'keep this draft' },
    }
    claimDraftForSession('origin', 'goal-draft')
    useChatStore.setState({ activeProject: '/p', projectSessions: { '/p': project } })
    useDraftsStore.setState({ byConnection: { local: [{
      id: 'goal-draft', text: '/goal Ship login', title: 'Ship login', docJson: null, attachments: [],
      projectPath: '/p', harness: 'codex', model: null, permissionMode: null, settings: {},
      originSessionId: 'origin', createdAt: '', updatedAt: '',
    }] } })
    const savedDraft = useDraftsStore.getState().byConnection.local[0]
    const saving = useDraftsStore.getState().saveDraft('local', savedDraft)

    const message: ChatMessage = { ...makeMessage('goal-user', 'user'), providerId: 'codex', content: [{ type: 'text', text: '/goal Ship login' }] }
    useChatStore.getState().handleAgentEvent({ type: 'user_message_appended', sessionId: 'origin', projectPath: '/p', message })
    await vi.waitFor(() => expect(deleteDraft).toHaveBeenCalledWith('local', 'goal-draft'))
    finishSave(savedDraft)
    await saving
    await promoteDraftIfUnsent(useChatStore.getState(), '/p', 'origin')

    const sessions = useChatStore.getState().projectSessions['/p']._sessions
    expect(sessions.origin.messages).toEqual([expect.objectContaining(message)])
    expect(sessions.origin.draftId).toBeNull()
    expect(sessions.other.draftText).toBe('keep this draft')
    expect(useDraftsStore.getState().byConnection.local).toEqual([])
  })

  it('merges host model and modelChange metadata into an optimistic user message on user_message_appended', () => {
    const optimistic = makeMessage('msg-1', 'user')
    const project = createDefaultProjectState()
    project._activeSessionId = 's1'
    project._sessions = {
      s1: { ...createDefaultPerSessionState(), messages: [optimistic], _historyHydrated: true },
    }
    useChatStore.setState({ activeProject: '/p', projectSessions: { '/p': project } })
    useChatStore.getState().handleAgentEvent({
      type: 'user_message_appended',
      projectPath: '/p',
      sessionId: 's1',
      message: {
        ...optimistic,
        metadata: {
          model: 'MiniMax-M3.1-Flash',
          modelChange: { fromModel: 'deepseek-v4-pro', toModel: 'MiniMax-M3.1-Flash' },
        },
      },
    })
    const updated = useChatStore.getState().projectSessions['/p']._sessions.s1.messages[0]
    expect(updated?.metadata?.model).toBe('MiniMax-M3.1-Flash')
    expect(updated?.metadata?.modelChange).toEqual({
      fromModel: 'deepseek-v4-pro',
      toModel: 'MiniMax-M3.1-Flash',
    })
  })
})

describe('session control projection', () => {
  it('a native phone grant creates its observation state and carries the harness identity', () => {
    useChatStore.getState().handleAgentEvent({
    type: "session_control_changed",
    projectPath: '/p',
    sessionId: 'sess-A',
    harnessId: 'codex',
    lease: sessionControlLeaseFixture('sess-A')
} as AgentEvent)

    const state = useChatStore.getState()
    expect(state.remoteSessions['/p']).toEqual(['sess-A'])
    const session = state.projectSessions['/p']._sessions['sess-A']
    expect(session).toBeDefined()
    expect(session._historyHydrated).toBe(false)
    expect(session.sessionProvider).toBe('codex')
    expect(session.preferredProvider).toBe('codex')
  })

  it('keeps the worktree a phone-created session runs in even though its row is not persisted yet', async () => {
    // The phone subscribes before its first message; main has no row to read yet.
    mockLoadStoredSession.mockResolvedValueOnce(null)
    useChatStore.getState().handleAgentEvent({
    type: "session_control_changed",
    projectPath: '/p',
    sessionId: 'sess-wt',
    harnessId: 'claude',
    worktreePath: '/p/.worktrees/feat',
    gitBranch: 'feat/x',
    lease: sessionControlLeaseFixture('sess-wt')
} as AgentEvent)
    await vi.waitFor(() => {
      expect(useChatStore.getState().projectSessions['/p']._sessions['sess-wt']._historyHydrated).toBe(true)
    })

    const session = useChatStore.getState().projectSessions['/p']._sessions['sess-wt']
    expect(session._worktreePath).toBe('/p/.worktrees/feat')
    expect(session._gitBranch).toBe('feat/x')
  })

  it('a window grant keeps its composer writable and leaves history to the snapshot', () => {
    useChatStore.getState().handleAgentEvent({
    type: "session_control_changed",
    projectPath: '/p',
    sessionId: 'sess-B',
    harnessId: 'claude',
    lease: sessionControlLeaseFixture('sess-B', "window:test")
} as AgentEvent)

    const state = useChatStore.getState()
    expect(state.remoteSessions['/p']).toBeUndefined()
    const session = state.projectSessions['/p']._sessions['sess-B']
    expect(session).toBeDefined()
    expect(session._historyHydrated).toBe(false)
    expect(session.sessionProvider).toBe('claude')
  })

  it('stays locked past the first expiry while main keeps renewing the phone grant', async () => {
    const { isRemoteSession } = await import('../index')
    vi.useFakeTimers()
    try {
      useChatStore.getState().handleAgentEvent({ type: 'session_control_changed', projectPath: '/p', sessionId: 'sess-R',
        harnessId: 'claude', lease: sessionControlLeaseFixture('sess-R') } as AgentEvent)
      // Renewals do not broadcast; only main's `lease: null` unlocks.
      vi.advanceTimersByTime(120_000)
      expect(isRemoteSession(useChatStore.getState(), '/p', 'sess-R')).toBe(true)

      useChatStore.getState().handleAgentEvent({ type: 'session_control_changed', projectPath: '/p', sessionId: 'sess-R',
        harnessId: 'claude', lease: null } as AgentEvent)
      expect(isRemoteSession(useChatStore.getState(), '/p', 'sess-R')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('mounted session eviction protection', () => {
  function seedTwoSessions() {
    const proj = createDefaultProjectState()
    proj._activeSessionId = 'sid-active'
    proj._sessions = {
      'sid-active': { ...createDefaultPerSessionState(), _historyHydrated: true },
      'sid-mounted': { ...createDefaultPerSessionState(), _historyHydrated: true, status: 'streaming' },
    }
    useChatStore.setState({ projectSessions: { '/p': proj }, activeProject: '/p', mountedSessions: {} })
  }

  it('evicts a non-active session that goes idle when it is not mounted', () => {
    seedTwoSessions()
    useChatStore.getState().handleAgentEvent({ type: 'status_change', projectPath: '/p', sessionId: 'sid-mounted', status: 'idle' } as AgentEvent)
    expect(useChatStore.getState().projectSessions['/p']._sessions['sid-mounted']).toBeUndefined()
  })

  it('keeps a non-active session that goes idle while it is mounted', () => {
    seedTwoSessions()
    useChatStore.setState({ mountedSessions: { '/p': ['sid-mounted'] } })
    useChatStore.getState().handleAgentEvent({ type: 'status_change', projectPath: '/p', sessionId: 'sid-mounted', status: 'idle' } as AgentEvent)
    const sess = useChatStore.getState().projectSessions['/p']._sessions['sid-mounted']
    expect(sess).toBeDefined()
    expect(sess.status).toBe('idle')
  })

  it('mountSession registers protection and ensures a session entry (even cross-project)', async () => {
    await useChatStore.getState().mountSession('/q', 'sid-x')
    const state = useChatStore.getState()
    expect(state.mountedSessions['/q']).toEqual(['sid-x'])
    expect(state.projectSessions['/q']._sessions['sid-x']).toBeDefined()
  })

  it('unmountSession removes protection so the session can be evicted again', () => {
    seedTwoSessions()
    useChatStore.setState({ mountedSessions: { '/p': ['sid-mounted'] } })
    useChatStore.getState().unmountSession('/p', 'sid-mounted')
    expect(useChatStore.getState().mountedSessions['/p']).toBeUndefined()
    useChatStore.getState().handleAgentEvent({ type: 'status_change', projectPath: '/p', sessionId: 'sid-mounted', status: 'idle' } as AgentEvent)
    expect(useChatStore.getState().projectSessions['/p']._sessions['sid-mounted']).toBeUndefined()
  })

  it('does NOT evict a remote node project session (no desktop SQLite backup)', () => {
    // remote:<connectionId>:<hostPath> sessions only live in renderer memory + node.
    // Idle eviction forced cold rehydrate and occasionally dropped stream-only
    // assistant turns (interrupted / catalog lag).
    const projectKey = 'remote:env-1:/work/app'
    const proj = createDefaultProjectState()
    proj._activeSessionId = 'sid-active'
    proj._sessions = {
      'sid-active': { ...createDefaultPerSessionState(), _historyHydrated: true },
      'sid-bg': {
        ...createDefaultPerSessionState(),
        _historyHydrated: true,
        status: 'streaming',
        messages: [makeMessage('asst-keep', 'assistant')],
      },
    }
    useChatStore.setState({
      projectSessions: { [projectKey]: proj },
      activeProject: projectKey,
      mountedSessions: {},
      remoteSessions: {},
    })

    useChatStore.getState().handleAgentEvent({
      type: 'status_change',
      projectPath: projectKey,
      sessionId: 'sid-bg',
      status: 'idle',
    } as AgentEvent)

    const bg = useChatStore.getState().projectSessions[projectKey]!._sessions['sid-bg']
    expect(bg).toBeDefined()
    expect(bg.status).toBe('idle')
    expect(bg.messages.map((m) => m.id)).toEqual(['asst-keep'])
  })
})

describe('session control revocation', () => {
  it('revocation removes the exact controlled session', () => {
    useChatStore.getState().handleAgentEvent({
    type: "session_control_changed",
    projectPath: '/p',
    sessionId: 'sess-A',
    lease: sessionControlLeaseFixture('sess-A'),
    harnessId: "claude"
} as AgentEvent)
    expect(useChatStore.getState().remoteSessions['/p']).toEqual(['sess-A'])

    useChatStore.getState().handleAgentEvent({
    type: "session_control_changed",
    projectPath: '/p',
    sessionId: 'sess-A',
    lease: null,
    harnessId: "claude"
} as AgentEvent)

    expect(useChatStore.getState().remoteSessions['/p']).toBeUndefined()
  })

  it('a revoked grant clears observation state without a subscription flag', () => {
    useChatStore.getState().handleAgentEvent({
    type: "session_control_changed",
    projectPath: '/p',
    sessionId: 'sess-A',
    lease: sessionControlLeaseFixture('sess-A'),
    harnessId: "claude"
} as AgentEvent)

    useChatStore.getState().handleAgentEvent({
    type: "session_control_changed",
    projectPath: '/p',
    sessionId: 'sess-A',
    lease: null,
    harnessId: "claude"
} as AgentEvent)

    expect(useChatStore.getState().remoteSessions).toEqual({})
  })
})

describe('provider_changed', () => {
  it('triggers refreshCodexModels(true) when harnessId=codex', () => {
    const refreshSpy = vi.fn().mockResolvedValue(undefined)
    useChatStore.setState({ refreshCodexModels: refreshSpy } as never)

    useChatStore.getState().handleAgentEvent({
      type: 'provider_changed',
      harnessId: 'codex',
    } as AgentEvent)

    expect(refreshSpy).toHaveBeenCalledTimes(1)
    expect(refreshSpy).toHaveBeenCalledWith(true)
  })

  it('does NOT trigger refreshCodexModels for non-codex harness', () => {
    const refreshSpy = vi.fn().mockResolvedValue(undefined)
    useChatStore.setState({ refreshCodexModels: refreshSpy } as never)

    useChatStore.getState().handleAgentEvent({
      type: 'provider_changed',
      harnessId: 'claude',
    } as AgentEvent)

    expect(refreshSpy).not.toHaveBeenCalled()
  })

  it('refetches the open remote host catalog', async () => {
    const { useSettingsStore } = await import('../../settings')
    const fetchProviderData = vi.fn().mockResolvedValue(undefined)
    useSettingsStore.setState({ providerScope: 'conn-1', fetchProviderData })
    const accounts = vi.fn()
    window.addEventListener('claude-accounts-changed', accounts)
    try {
      useChatStore.getState().handleAgentEvent({
        type: 'provider_changed',
        harnessId: 'claude',
        provider: null,
      } as AgentEvent)
      await vi.waitFor(() => expect(fetchProviderData).toHaveBeenCalled())
      expect(accounts).toHaveBeenCalled()
    } finally {
      window.removeEventListener('claude-accounts-changed', accounts)
      useSettingsStore.setState({ providerScope: 'local' })
    }
  })

  it('refreshes the remote host named on the event without a local catalog read', async () => {
    const { useSettingsStore } = await import('../../settings')
    const fetchProviderData = vi.fn().mockResolvedValue(undefined)
    useSettingsStore.setState({ providerScope: 'local', fetchProviderData })
    const accounts = vi.fn()
    window.addEventListener('claude-accounts-changed', accounts)
    try {
      useChatStore.getState().handleAgentEvent({
        type: 'provider_changed',
        harnessId: 'claude',
        provider: null,
        connectionId: 'conn-9',
      } as AgentEvent)
      await vi.waitFor(() => expect(accounts).toHaveBeenCalled())
      expect(fetchProviderData).not.toHaveBeenCalled()
      expect(accounts.mock.calls[0]?.[0]?.detail).toEqual({ connectionId: 'conn-9' })
    } finally {
      window.removeEventListener('claude-accounts-changed', accounts)
    }
  })

  it('does not refresh remote accounts for a local codex provider change', async () => {
    const { useSettingsStore } = await import('../../settings')
    useSettingsStore.setState({ providerScope: 'local' })
    const accounts = vi.fn()
    window.addEventListener('claude-accounts-changed', accounts)
    try {
      useChatStore.getState().handleAgentEvent({
        type: 'provider_changed',
        harnessId: 'codex',
        provider: null,
      } as AgentEvent)
      await import('../../settings')
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(accounts).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('claude-accounts-changed', accounts)
    }
  })
})

describe('additional_dirs_changed', () => {
  function seedDirs() {
    const project = createDefaultProjectState()
    project._activeSessionId = 'sid-1'
    project._sessions = {
      'sid-1': {
        ...createDefaultPerSessionState(),
        additionalDirs: ['/old-session'],
        additionalDirsDirty: true,
      },
    }
    project.projectExtraDirs = ['/old-workspace']
    useChatStore.setState({ projectSessions: { '/p': project }, activeProject: '/p' })
  }

  it('writes one harness-neutral project set and the session scope', () => {
    seedDirs()

    useChatStore.getState().handleAgentEvent({
      type: 'additional_dirs_changed',
      projectPath: '/p',
      sessionId: 'sid-1',
      additionalDirectories: ['/workspace', '/session'],
      workspaceDirs: ['/workspace'],
      sessionAdditionalDirs: ['/session'],
    } as AgentEvent)

    const project = useChatStore.getState().projectSessions['/p']
    expect(project.projectExtraDirs).toEqual(['/workspace'])
    expect(project._sessions['sid-1'].additionalDirs).toEqual(['/session'])
    expect(project._sessions['sid-1'].additionalDirsDirty).toBe(false)
  })

  it('clears the project set when the last workspace folder is removed', () => {
    seedDirs()

    useChatStore.getState().handleAgentEvent({
      type: 'additional_dirs_changed',
      projectPath: '/p',
      sessionId: 'sid-1',
      additionalDirectories: [],
      workspaceDirs: [],
      sessionAdditionalDirs: [],
    } as AgentEvent)

    expect(useChatStore.getState().projectSessions['/p'].projectExtraDirs).toEqual([])
  })
})

describe('working_directory_changed', () => {
  function seedTwoSessions() {
    const project = createDefaultProjectState()
    project._activeSessionId = 'sid-1'
    project._sessions = {
      'sid-1': { ...createDefaultPerSessionState(), cwd: '/p' },
      'sid-2': { ...createDefaultPerSessionState(), cwd: '/p' },
    }
    useChatStore.setState({ projectSessions: { '/p': project }, activeProject: '/p' })
  }
  const moved = (sessionId: string, worktreePath: string | null, gitBranch: string | null) => ({
    type: 'working_directory_changed', projectPath: '/p', sessionId,
    cwd: worktreePath ?? '/p', worktreePath, gitBranch,
  }) as AgentEvent

  it('moves the session and the project surfaces into the worktree the agent entered', () => {
    seedTwoSessions()
    useChatStore.getState().handleAgentEvent(moved('sid-1', '/p/.claude/worktrees/x', 'worktree-x'))

    expect(useChatStore.getState().projectSessions['/p']._sessions['sid-1']).toMatchObject({
      cwd: '/p/.claude/worktrees/x', _worktreePath: '/p/.claude/worktrees/x', _gitBranch: 'worktree-x',
    })
    expect(mockSetActiveWorktree).toHaveBeenCalledWith('/p', '/p/.claude/worktrees/x')

    useChatStore.getState().handleAgentEvent(moved('sid-1', null, null))
    expect(useChatStore.getState().projectSessions['/p']._sessions['sid-1']).toMatchObject({ cwd: '/p', _worktreePath: null, _gitBranch: null })
    expect(mockSetActiveWorktree).toHaveBeenLastCalledWith('/p', null)
  })

  it('leaves the project surfaces alone when a background session moves', () => {
    seedTwoSessions()
    useChatStore.getState().handleAgentEvent(moved('sid-2', '/p/.claude/worktrees/y', 'worktree-y'))

    expect(useChatStore.getState().projectSessions['/p']._sessions['sid-2']._worktreePath).toBe('/p/.claude/worktrees/y')
    expect(mockSetActiveWorktree).not.toHaveBeenCalled()
  })
})

describe('session_title_changed', () => {
  it('updates agentTitles, projectSessions[].sessions[].title, and _sessions[].._title together', () => {
    const proj = createDefaultProjectState()
    proj._activeSessionId = 'sid-1'
    proj._sessions = { 'sid-1': { ...createDefaultPerSessionState(), _title: null } }
    proj.sessions = [
      { sessionId: 'sid-1', title: 'old title' } as never,
      { sessionId: 'sid-2', title: 'untouched' } as never,
    ]
    useChatStore.setState({ projectSessions: { '/p': proj } })

    useChatStore.getState().handleAgentEvent({
      type: 'session_title_changed',
      sessionId: 'sid-1',
      title: 'new title',
      projectPath: '/p',
    } as AgentEvent)

    const state = useChatStore.getState()
    expect(state.agentTitles['sid-1']).toBe('new title')
    const after = state.projectSessions['/p']
    expect(after.sessions[0].title).toBe('new title')
    expect(after.sessions[1].title).toBe('untouched')
    expect(after._sessions['sid-1']._title).toBe('new title')
  })

  it('writes agentTitles even when projectPath is omitted (global title only)', () => {
    useChatStore.getState().handleAgentEvent({
      type: 'session_title_changed',
      sessionId: 'sid-x',
      title: 'just-the-title',
    } as AgentEvent)

    expect(useChatStore.getState().agentTitles['sid-x']).toBe('just-the-title')
  })
})

describe('per-session routing edge cases', () => {
  it('lazy_session creates a new session entry when sessionId is not in _sessions and logs [session-drift]', () => {
    const proj = createDefaultProjectState()
    proj._activeSessionId = 'sid-A'
    proj._sessions = { 'sid-A': createDefaultPerSessionState() }
    useChatStore.setState({ projectSessions: { '/p': proj }, activeProject: '/p' })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    useChatStore.getState().handleAgentEvent({
      type: 'status_change',
      projectPath: '/p',
      sessionId: 'sid-B',
      status: 'streaming',
    } as AgentEvent)

    const after = useChatStore.getState().projectSessions['/p']
    expect(after._sessions['sid-B']).toBeDefined()
    expect(after._sessions['sid-B']._historyHydrated).toBe(false)
    expect(warnSpy).toHaveBeenCalledWith(
      '[session-drift] lazy_session created from incoming event',
      expect.objectContaining({ eventType: 'status_change', eventSessionId: 'sid-B', activeSid: 'sid-A' }),
    )
    warnSpy.mockRestore()
  })

  it('drops events that have no eventSessionId AND no _activeSessionId, and traces session.route.dropped', () => {
    const proj = createDefaultProjectState()
    proj._activeSessionId = null
    useChatStore.setState({ projectSessions: { '/p': proj }, activeProject: '/p' })

    const before = useChatStore.getState().projectSessions

    useChatStore.getState().handleAgentEvent({
      type: 'status_change',
      projectPath: '/p',
      status: 'streaming',
    } as AgentEvent)

    expect(useChatStore.getState().projectSessions).toBe(before)
    expect(mockTrace).toHaveBeenCalledWith(
      'session.route.dropped',
      'status_change',
      expect.objectContaining({ reason: 'no_route', activeSid: null }),
    )
  })
})

describe('syncLiveSnapshots', () => {
  it('swallows getLiveSnapshots errors and leaves state untouched', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockGetLiveSnapshots.mockRejectedValueOnce(new Error('boom'))
    const before = useChatStore.getState().projectSessions

    await expect(useChatStore.getState().syncLiveSnapshots()).resolves.toBeUndefined()

    expect(useChatStore.getState().projectSessions).toBe(before)
    expect(warnSpy).toHaveBeenCalledWith('[chat] getLiveSnapshots failed:', expect.any(Error))
    warnSpy.mockRestore()
  })

  it('returns early without mutating projectSessions when entries is empty', async () => {
    mockGetLiveSnapshots.mockResolvedValueOnce([])
    const before = useChatStore.getState().projectSessions

    await useChatStore.getState().syncLiveSnapshots()

    expect(useChatStore.getState().projectSessions).toBe(before)
  })

  it('merges live snapshot with prevSession using Math.max for totalCostUsd and contextTokens', async () => {
    const proj = createDefaultProjectState()
    const seedSession = {
      ...createDefaultPerSessionState(),
      totalCostUsd: 5,
      contextTokens: 999,
    }
    proj._activeSessionId = 'sid-1'
    proj._sessions = { 'sid-1': seedSession }
    useChatStore.setState({ projectSessions: { '/p': proj } })

    mockGetLiveSnapshots.mockResolvedValueOnce([
      {
        sid: 'sid-1',
        projectPath: '/p',
        isActive: true,
        isStreaming: false,
        permissionMode: 'default',
        sandboxInfo: { enabled: true, autoAllowBash: false },
        snapshot: {
          id: 'sid-1',
          projectPath: '/p',
          cwd: '/p',
          providerId: 'claude',
          harnessId: 'claude',
          status: 'idle',
          providerSessionId: null,
          currentMessageId: null,
          createdAt: 0,
          lastUserMessageAt: null,
          messages: [],
          totalCostUsd: 3,
          contextTokens: 50,
          title: null,
          isWorktree: false,
          worktreePath: null,
          gitBranch: null,
          worktreeMissing: false,
          apiProviderId: null,
        },
        pendingInteractions: [],
        replayEvents: [],
      },
    ])

    await useChatStore.getState().syncLiveSnapshots()

    const merged = useChatStore.getState().projectSessions['/p']._sessions['sid-1']
    expect(merged.totalCostUsd).toBe(5)
    expect(merged.contextTokens).toBe(999)
  })

  it('replayEvents handler errors are logged with [chat] replay event error: and processing continues', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const goodReplay = makeMessage('m1', 'assistant')
    void goodReplay

    mockGetLiveSnapshots.mockResolvedValueOnce([
      {
        sid: 'sid-1',
        projectPath: '/p',
        isActive: true,
        isStreaming: false,
        permissionMode: 'default',
        sandboxInfo: { enabled: true, autoAllowBash: false },
        snapshot: {
          id: 'sid-1',
          projectPath: '/p',
          cwd: '/p',
          providerId: 'claude',
          harnessId: 'claude',
          status: 'idle',
          providerSessionId: null,
          currentMessageId: null,
          createdAt: 0,
          lastUserMessageAt: null,
          messages: [],
          totalCostUsd: 0,
          contextTokens: 0,
          title: null,
          isWorktree: false,
          worktreePath: null,
          gitBranch: null,
          worktreeMissing: false,
          apiProviderId: null,
        },
        pendingInteractions: [],
        replayEvents: [
          { type: 'message_start', projectPath: '/p', sessionId: 'sid-1' } as AgentEvent,
          {
            type: 'message_start',
            projectPath: '/p',
            sessionId: 'sid-1',
            message: makeMessage('m2', 'assistant') as never,
          } as AgentEvent,
        ],
      },
    ])

    await expect(useChatStore.getState().syncLiveSnapshots()).resolves.toBeUndefined()

    expect(warnSpy.mock.calls.some((c) => c[0] === '[chat] replay event error:')).toBe(true)
    const after = useChatStore.getState().projectSessions['/p']._sessions['sid-1']
    expect(after.messages.some((m) => m.id === 'm2')).toBe(true)
    warnSpy.mockRestore()
  })
})

describe('remote transcript window', () => {
  it('replaces the open session with the window rows and keeps the unsent bubble', () => {
    const proj = createDefaultProjectState()
    proj._activeSessionId = 'sid'
    const local = { ...makeMessage('u-local', 'user'), providerId: 'local', content: [{ type: 'text' as const, text: 'sending' }] }
    const shown = { ...makeMessage('a1', 'assistant'), content: [{ type: 'text' as const, text: 'old full body' }] }
    proj._sessions = {
      sid: {
        ...createDefaultPerSessionState(), _historyHydrated: true, status: 'streaming',
        messages: [shown, local],
        transcriptWindow: { older: null, newer: null, total: 1, summarized: true },
      },
    }
    useChatStore.setState({ projectSessions: { '/p': proj }, activeProject: '/p' })
    useChatStore.getState().handleAgentEvent({
      type: 'transcript_window',
      projectPath: '/p',
      sessionId: 'sid',
      holder: 'desktop:sid',
      patch: { messages: [], total: 40 },
      rows: [{
        ...makeMessage('a1', 'assistant'),
        content: [{ type: 'tool_use', toolName: 'Read', toolUseId: 't', input: '{}', status: 'complete', remoteDetail: '["a1","tool","t"]' }],
      }],
      edges: { older: { messageId: 'a1' }, newer: null, total: 40 },
    })
    const session = useChatStore.getState().projectSessions['/p']._sessions.sid
    expect(session.messages.map((message) => message.id)).toEqual(['a1', 'u-local'])
    expect(session.messages[0]?.content[0]).toMatchObject({ remoteDetail: '["a1","tool","t"]' })
    expect(JSON.stringify(session.messages)).not.toContain('old full body')
    expect(session.messages[1]?.content[0]).toMatchObject({ text: 'sending' })
    expect(session.transcriptWindow).toEqual({ older: { messageId: 'a1' }, newer: null, total: 40, summarized: true })
  })

  it('updates the todo panel from a window row whose call is already gone', () => {
    const proj = createDefaultProjectState()
    proj._activeSessionId = 'sid'
    const shown = { ...makeMessage('a1', 'assistant'), content: [{ type: 'text' as const, text: 'working' }] }
    proj._sessions = {
      sid: { ...createDefaultPerSessionState(), _historyHydrated: true, status: 'streaming', messages: [shown] },
    }
    useChatStore.setState({ projectSessions: { '/p': proj }, activeProject: '/p' })
    useChatStore.getState().handleAgentEvent({
      type: 'transcript_window',
      projectPath: '/p',
      sessionId: 'sid',
      holder: 'desktop:sid',
      patch: { messages: [], total: 1 },
      rows: [{
        ...makeMessage('a1', 'assistant'),
        content: [{
          type: 'todo_result', toolUseId: 'tw-1', summary: 'ok', todoToolName: 'TodoWrite',
          toolTodos: [{ content: 'Ship the window', status: 'in_progress', taskId: '1', activeForm: 'Shipping' }],
        }],
      }],
      edges: { older: null, newer: null, total: 1 },
    })
    const session = useChatStore.getState().projectSessions['/p']._sessions.sid
    expect(session.todos['1']).toMatchObject({ subject: 'Ship the window', status: 'in_progress', activeForm: 'Shipping' })
    expect(session.showTodos).toBe(true)
  })
})

describe('stalled streaming status', () => {
  function seedIdleSession(messages: ChatMessage[] = []) {
    const proj = createDefaultProjectState()
    proj._activeSessionId = 'sid'
    proj._sessions = {
      sid: { ...createDefaultPerSessionState(), _historyHydrated: true, status: 'idle', messages },
    }
    useChatStore.setState({ projectSessions: { '/p': proj }, activeProject: '/p' })
  }
  const sessionAt = () => useChatStore.getState().projectSessions['/p']._sessions.sid

  it('returns to streaming when a new assistant turn opens against an idle session', () => {
    seedIdleSession()
    useChatStore.getState().handleAgentEvent({
      type: 'message_start',
      projectPath: '/p',
      sessionId: 'sid',
      message: makeMessage('a2', 'assistant'),
    } as AgentEvent)
    expect(sessionAt().status).toBe('streaming')
  })

  it('returns to streaming on a delta for a message that is still streaming', () => {
    seedIdleSession([makeMessage('a1', 'assistant')])
    useChatStore.getState().handleAgentEvent({
      type: 'content_delta',
      projectPath: '/p',
      sessionId: 'sid',
      messageId: 'a1',
      delta: { type: 'text', text: 'more' },
    } as AgentEvent)
    expect(sessionAt().status).toBe('streaming')
  })

  it('stays idle for a trailing delta against a finished message', () => {
    seedIdleSession([{ ...makeMessage('a1', 'assistant'), status: 'complete' }])
    useChatStore.getState().handleAgentEvent({
      type: 'content_delta',
      projectPath: '/p',
      sessionId: 'sid',
      messageId: 'a1',
      delta: { type: 'text', text: 'late' },
    } as AgentEvent)
    expect(sessionAt().status).toBe('idle')
  })

  it('stays idle for replayed history deltas', () => {
    seedIdleSession([makeMessage('a1', 'assistant')])
    useChatStore.getState().handleAgentEvent({
      type: 'content_delta',
      projectPath: '/p',
      sessionId: 'sid',
      messageId: 'a1',
      isReplay: true,
      delta: { type: 'text', text: 'history' },
    } as AgentEvent)
    expect(sessionAt().status).toBe('idle')
  })

  it('stays idle when syncLiveSnapshots replays a pending permission onto a settled session', async () => {
    // Drives the real path rather than a hand-dispatched event: syncLiveSnapshots
    // writes idle from `isStreaming: false`, then re-delivers pendingInteractions
    // through this same reducer. Reviving on those would invent liveness main
    // just denied, and offer a Stop that Session.interrupt() refuses.
    const proj = createDefaultProjectState()
    proj._activeSessionId = 'sid'
    proj._sessions = { sid: { ...createDefaultPerSessionState(), _historyHydrated: true, status: 'streaming' } }
    useChatStore.setState({ projectSessions: { '/p': proj }, activeProject: '/p' })

    mockGetLiveSnapshots.mockResolvedValueOnce([
      {
        sid: 'sid',
        projectPath: '/p',
        isActive: true,
        isStreaming: false,
        permissionMode: 'default',
        sandboxInfo: { enabled: true, autoAllowBash: false },
        snapshot: {
          id: 'sid',
          projectPath: '/p',
          cwd: '/p',
          providerId: 'claude',
          harnessId: 'claude',
          status: 'idle',
          providerSessionId: null,
          currentMessageId: null,
          createdAt: 0,
          lastUserMessageAt: null,
          messages: [],
          totalCostUsd: 0,
          contextTokens: 0,
          title: null,
          isWorktree: false,
          worktreePath: null,
          gitBranch: null,
          worktreeMissing: false,
          apiProviderId: null,
        },
        replayEvents: [],
        pendingInteractions: [
          {
            type: 'permission_request',
            projectPath: '/p',
            sessionId: 'sid',
            request: { requestId: 'perm-1', toolName: 'Bash', input: {}, suggestions: [] },
          },
        ],
      },
    ])

    await useChatStore.getState().syncLiveSnapshots()

    expect(sessionAt().status).toBe('idle')
    expect(sessionAt().pendingPermissions).toHaveLength(1)
  })
})


describe('native control snapshot recovery', () => {
  const live = (controlLease: ReturnType<typeof sessionControlLeaseFixture> | null) => ({
    sid: 's', projectPath: '/p', isActive: true, isStreaming: false, controlLease,
    permissionMode: 'default', sandboxInfo: { enabled: false, autoAllowBash: false }, uiSettings: {},
    snapshot: { messages: [], harnessId: 'claude', status: 'idle', totalCostUsd: 0, contextTokens: 0 },
    replayEvents: [], pendingInteractions: [],
  })
  it('restores a missed phone grant on window focus and clears it from a newer snapshot', async () => {
    const grant = sessionControlLeaseFixture('s')
    mockGetLiveSnapshots.mockResolvedValueOnce([live(grant)])
    await useChatStore.getState().syncLiveSnapshots()
    expect(useChatStore.getState().projectSessions['/p']._sessions.s._controlLease).toEqual(grant)
    expect(useChatStore.getState().remoteSessions['/p']).toEqual(['s'])
    mockGetLiveSnapshots.mockResolvedValueOnce([live(null)])
    await useChatStore.getState().syncLiveSnapshots()
    expect(useChatStore.getState().projectSessions['/p']._sessions.s._controlLease).toBeNull()
    expect(useChatStore.getState().remoteSessions['/p']).toBeUndefined()
  })
  it('keeps a control notice newer than an in-flight snapshot receipt', async () => {
    let resume!: (value: ReturnType<typeof live>[]) => void
    mockGetLiveSnapshots.mockReturnValueOnce(new Promise(resolve => { resume = resolve }))
    const syncing = useChatStore.getState().syncLiveSnapshots()
    useChatStore.getState().handleAgentEvent({ type: 'session_control_changed', projectPath: '/p', sessionId: 's', lease: null, harnessId: 'claude' })
    resume([live(sessionControlLeaseFixture('s'))])
    await syncing
    expect(useChatStore.getState().projectSessions['/p']._sessions.s._controlLease).toBeNull()
    expect(useChatStore.getState().remoteSessions['/p']).toBeUndefined()
  })
})

describe('background bash output lifecycle', () => {
  it('marks bash output finished and stops live watch when task_notification completes', async () => {
    const project = createDefaultProjectState()
    project._activeSessionId = 's1'
    project._sessions = {
      s1: {
        ...createDefaultPerSessionState(),
        messages: [makeMessage('m1', 'assistant')],
      },
    }
    useChatStore.setState({
      activeProject: '/p',
      projectSessions: { '/p': project },
    })

    useChatStore.getState().handleAgentEvent({
      type: 'task_started',
      projectPath: '/p',
      sessionId: 's1',
      taskId: 's1/task-157',
      toolUseId: 'call-157',
      description: 'bun install',
      taskType: 'local_bash',
    })
    useChatStore.getState().handleAgentEvent({
      type: 'content_delta',
      projectPath: '/p',
      sessionId: 's1',
      messageId: 'm1',
      delta: {
        type: 'tool_result',
        toolUseId: 'call-157',
        summary: 'Installed 251 packages',
        outputPath: '/tmp/task-157.log',
      },
    })
    useChatStore.getState().handleAgentEvent({
      type: 'task_notification',
      projectPath: '/p',
      sessionId: 's1',
      taskId: 's1/task-157',
      toolUseId: 'call-157',
      taskStatus: 'completed',
      outputFile: '/tmp/task-157.log',
      summary: 'Installed 251 packages',
    })

    expect(useChatStore.getState()._bashOutputs['call-157']?.finished).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(mockWindowApp.watchBashOutput).not.toHaveBeenCalled()
    expect(mockWindowApp.unwatchBashOutput).toHaveBeenCalledWith('call-157')
  })

  it('does not promote an unattended unread live snapshot to _activeSessionId and preserves unseen state', async () => {
    mockGetLiveSnapshots.mockResolvedValueOnce([{
      sid: 'auto-1',
      projectPath: '/p',
      isActive: false,
      isStreaming: false,
      unattended: true,
      unread: true,
      permissionMode: 'bypassPermissions',
      sandboxInfo: { enabled: false, autoAllowBash: false },
      uiSettings: {},
      snapshot: {
        messages: [makeMessage('m1', 'assistant')],
        harnessId: 'claude',
        status: 'idle',
        totalCostUsd: 0,
        contextTokens: 0,
      },
      replayEvents: [],
      pendingInteractions: [],
    }])

    await useChatStore.getState().syncLiveSnapshots()

    const project = useChatStore.getState().projectSessions['/p']
    expect(project._activeSessionId).toBeNull()
    expect(project.unseenCompletedSessions.has('auto-1')).toBe(true)
  })
})
