/** @vitest-environment jsdom */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { AppSettings, ChatMessage, ClaudeResources, CodexResources, HarnessId, ModelOption } from '@superone/shared/agent-types'
import { HARNESS_LAUNCH_OPTIONS } from '@superone/shared/launch-options'
import { primeSuggestionPreferences, resetSuggestionPreferencesMemoryForTests } from '@/lib/suggestion-preferences-memory'
import { clearAllContextUsageHolds } from './context-usage-hold'

/**
 * Per-harness preference block carrying only what session defaults read.
 * Each harness owns its own mode now, so a test has to say which one it means.
 */
function agentPreferenceWith(
  modes: Partial<Record<HarnessId, string>> = {},
): AppSettings['agentPreference'] {
  return Object.fromEntries(
    (Object.keys(HARNESS_LAUNCH_OPTIONS) as HarnessId[]).map((harnessId) => [harnessId, {
      defaultPermissionMode: modes[harnessId] ?? '',
      defaultSandboxMode: '',
      defaultPermissionPreset: '',
      brandHue: null, darkBrandHue: null,
      tokenOverrides: {}, darkTokenOverrides: {},
    }]),
  ) as unknown as AppSettings['agentPreference']
}

const mockSetActiveWorktree = vi.fn()
const mockClearWorktree = vi.fn().mockResolvedValue(undefined)
const localStorageState = new Map<string, string>()
const mockLocalStorage = {
  getItem: vi.fn((key: string) => localStorageState.get(key) ?? null),
  setItem: vi.fn((key: string, value: string) => { localStorageState.set(key, value) }),
  removeItem: vi.fn((key: string) => { localStorageState.delete(key) }),
  clear: vi.fn(() => { localStorageState.clear() }),
}

vi.mock('@/stores/app', () => ({
  useAppStore: {
    getState: () => ({
      _worktrees: {},
      getWorktreeState: () => ({ pendingBaseBranch: null }),
      setActiveWorktree: mockSetActiveWorktree,
      clearWorktree: mockClearWorktree,
      clearWorktreeMirror: vi.fn(),
      sandboxCapability: { supportLevel: 'always', platform: 'darwin', defaultMode: 'on' },
      sandboxProbe: null,
      probeSandbox: vi.fn(async () => ({ ok: true as const })),
    }),
  },
}))

const saveDraft = vi.fn().mockResolvedValue(undefined)
vi.mock('../../drafts', () => ({
  useDraftsStore: { getState: () => ({ saveDraft }) },
}))

const mockSeedFromCurrent = vi.fn()
const mockClearForSession = vi.fn()
vi.mock('@/stores/activity-view-state', () => ({
  useActivityViewStateStore: { getState: () => ({ seedFromCurrent: mockSeedFromCurrent, clearForSession: mockClearForSession }) },
}))

const mockMiniAppStore: { openApps: Record<string, unknown>; apps: Array<{ id: string }> } = {
  openApps: {},
  apps: [],
}
vi.mock('@/stores/miniapp', () => ({
  useMiniAppStore: { getState: () => mockMiniAppStore, setState: vi.fn() },
}))

const mockLoadStoredSession = vi.fn().mockResolvedValue(null)
vi.mock('@/lib/session-client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/session-client')>(),
  loadStoredSession: (...args: Parameters<typeof import('@/lib/session-client').loadStoredSession>) => mockLoadStoredSession(...args),
}))

const mockWindowAgent = {
  prewarm: vi.fn().mockResolvedValue(undefined),
  activateSession: vi.fn().mockResolvedValue(undefined),
  setSessionForeground: vi.fn().mockResolvedValue(undefined),
  parkSession: vi.fn().mockResolvedValue({ permissionMode: 'default', sandboxInfo: { enabled: false, autoAllowBash: false } }),
}

const mockWindowApp = {
  trace: vi.fn(),
  unwatchBashOutput: vi.fn(),
  worktreeExists: vi.fn().mockResolvedValue(true),
  getAppSettings: vi.fn().mockResolvedValue({
    analyticsEnabled: true,
    agentPreference: {
      claude: { defaultModel: '', defaultEffort: '', defaultPermissionMode: '', defaultSandboxMode: '' },
      codex: { defaultModel: '', defaultReasoningEffort: '', defaultPermissionPreset: '' },
      'acp-grok': { defaultModel: '', defaultEffort: '', defaultPermissionMode: '' },
      'acp-antigravity': { defaultModel: '', defaultEffort: '', defaultPermissionMode: '' },
    },
  }),
  saveAppSettings: vi.fn().mockResolvedValue(undefined),
  connectClaude: vi.fn().mockResolvedValue({
    models: [], account: {}, slashCommands: [], skills: [], commands: [], agents: [], outputStyles: [],
  }),
  connectCodex: vi.fn().mockResolvedValue({ models: [], prompts: [] }),
  codexListSkills: vi.fn().mockResolvedValue([]),
  listAcpAgents: vi.fn().mockResolvedValue({ agents: [], selectedAgentId: null, modelsByAgentId: {} }),
  refreshAcpModels: vi.fn().mockResolvedValue({ agents: [], selectedAgentId: null, modelsByAgentId: {} }),
}

const mockMiniApp = { authorize: vi.fn().mockResolvedValue(undefined) }
const mockWindowEnvironment = {
  disconnectSessionController: vi.fn().mockResolvedValue(undefined),
  callSession: vi.fn().mockResolvedValue(null), resumeRemoteSessionEvents: vi.fn().mockResolvedValue(undefined) }

const eventTarget = new EventTarget()
vi.stubGlobal('window', {
  agent: mockWindowAgent,
  app: mockWindowApp,
  miniapp: mockMiniApp,
  environment: mockWindowEnvironment,
  localStorage: mockLocalStorage,
  dispatchEvent: (e: Event) => eventTarget.dispatchEvent(e),
  addEventListener: (t: string, h: EventListenerOrEventListenerObject) => eventTarget.addEventListener(t, h),
  removeEventListener: (t: string, h: EventListenerOrEventListenerObject) => eventTarget.removeEventListener(t, h),
})
vi.stubGlobal('localStorage', mockLocalStorage)

const { useChatStore } = await import('../index')
const { useCodexRealtimeViewStore } = await import('../../codex-realtime-view')
const { defaultPrefsCache } = await import('./prefs-cache')
const { sessionTurnRequest } = await import('./session-turn')

const PATH = '/p-test'

function resetStore() {
  useChatStore.setState({
    projectSessions: {},
    activeProject: null,
    remoteSessions: {},
    _previousFocusedSession: null,
    harnessResources: { claude: null, codex: null, 'acp-grok': null, 'acp-antigravity': null, opencode: null, cursor: null, dsh: null },
    initializedHarnesses: new Set(),
    _bashOutputs: {},
  })
}

function setCodexResources(partial: Partial<CodexResources>) {
  useChatStore.getState().setHarnessResources('codex', { models: [], prompts: [], ...partial })
}

function setClaudeResources(partial: Partial<ClaudeResources>) {
  useChatStore.getState().setHarnessResources('claude', {
    models: [], account: {} as never, slashCommands: [], skills: [], commands: [], agents: [], outputStyles: [],
    ...partial,
  })
}

function setDeepseekResources(models: ModelOption[]) {
  useChatStore.setState((s) => ({
    harnessResources: {
      ...s.harnessResources,
      dsh: { models },
    },
    initializedHarnesses: new Set([...s.initializedHarnesses, 'dsh']),
  }))
}

/** Seed harness ACP cache with Grok models + effort modes (configByAgentId path). */
function seedGrokAcpCache(opts?: { selectedAgentId?: string | null }) {
  useChatStore.setState((s) => ({
    harnessResources: {
      ...s.harnessResources,
      'acp-grok': {
        agents: [
          { id: 'grok-build', name: 'Grok Build', installed: true, commandPreview: 'grok agent stdio' },
        ],
        selectedAgentId: opts?.selectedAgentId ?? 'grok-build',
        modelsByAgentId: {},
        configByAgentId: {
          'grok-build': {
            configOptions: [],
            extraModels: [
              { id: 'grok-4.5', name: 'Grok 4.5', description: '' },
              { id: 'grok-4.20', name: 'Grok 4.20', description: '' },
            ],
            selectedModelId: 'grok-4.5',
            modelConfigId: null,
            extraModes: [
              { id: 'low', name: 'Low', description: '' },
              { id: 'high', name: 'High', description: '' },
            ],
            selectedModeId: 'high',
            modeConfigId: null,
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        },
      },
    },
  }))
}

function setupProject(path: string = PATH) {
  useChatStore.getState().ensureSession(path)
  useChatStore.setState({ activeProject: path })
}

function patchSession(patch: Record<string, unknown>, path: string = PATH) {
  const state = useChatStore.getState()
  const proj = state.projectSessions[path]
  const sid = proj._activeSessionId!
  useChatStore.setState({
    projectSessions: {
      ...state.projectSessions,
      [path]: {
        ...proj,
        _sessions: { ...proj._sessions, [sid]: { ...proj._sessions[sid], ...patch } },
      },
    },
  })
}

function activeProjectState(path: string = PATH) {
  return useChatStore.getState().projectSessions[path]
}

function activeSession(path: string = PATH) {
  const proj = activeProjectState(path)
  return proj._sessions[proj._activeSessionId!]
}

function userMsg(id: string, providerId: 'claude' | 'codex' = 'claude'): ChatMessage {
  return { id, role: 'user', status: 'complete', content: [], createdAt: '', providerId }
}

beforeEach(() => {
  resetSuggestionPreferencesMemoryForTests()
  resetStore()
  clearAllContextUsageHolds()
  useCodexRealtimeViewStore.setState({ sessions: {} })
  vi.clearAllMocks()
  mockLocalStorage.clear()
  defaultPrefsCache.agentPreference = null
  defaultPrefsCache.claudeSelection = null
  defaultPrefsCache.codexSelection = null
})

describe('ensureSession draft harness', () => {
  it('starts a fresh draft on the primed suggestion harness instead of Claude', () => {
    primeSuggestionPreferences({
      harnessOrder: ['codex', 'claude'],
      suggestionHarness: { provider: 'codex', acpAgentId: null },
    })
    useChatStore.getState().ensureSession('/primed-draft')
    expect(activeSession('/primed-draft').preferredProvider).toBe('codex')
    expect(activeSession('/primed-draft').sessionProvider).toBeNull()
  })

  it('starts a fresh ACP draft on the primed agent', () => {
    primeSuggestionPreferences({
      harnessOrder: ['acp-grok', 'claude'],
      suggestionHarness: { provider: 'acp-grok', acpAgentId: 'grok-build' },
    })
    useChatStore.getState().ensureSession('/primed-grok')
    expect(activeSession('/primed-grok')).toMatchObject({
      preferredProvider: 'acp-grok',
      acpAgentId: 'grok-build',
    })
  })
})

describe('focusProjectImpl', () => {
  it('hands a remote draft to the host without following node events', async () => {
    const remotePath = 'remote:env-1:/work/project'
    useChatStore.getState().ensureSession(remotePath)

    await useChatStore.getState().focusProject(remotePath)

    expect(useChatStore.getState().activeProject).toBe(remotePath)
    const sessionId = activeProjectState(remotePath)._activeSessionId
    // The host answers nothing for a session it does not run locally.
    expect(mockWindowAgent.activateSession).toHaveBeenCalledWith(remotePath, sessionId, remotePath)
    expect(mockWindowEnvironment.resumeRemoteSessionEvents).not.toHaveBeenCalled()
  })

  it('mints a UI draft session for remote projects so model/provider prefs stick', () => {
    const remotePath = 'remote:env-1:/work/project'
    useChatStore.getState().ensureSession(remotePath)

    const proj = useChatStore.getState().projectSessions[remotePath]
    expect(proj).toBeTruthy()
    // UI draft is required so model/provider prefs stick; first send materializes
    // a real node session via resolveNodeSessionId (does not session.send the draft id).
    expect(proj._activeSessionId).toBeTruthy()
    expect(Object.keys(proj._sessions)).toHaveLength(1)
  })

  it('activates the focused local session on its host', async () => {
    useChatStore.getState().ensureSession(PATH)
    const sessionId = activeProjectState()._activeSessionId

    await useChatStore.getState().focusProject(PATH)

    expect(mockWindowAgent.activateSession).toHaveBeenCalledWith(PATH, sessionId, PATH)
  })

  it('does not carry an unsent composer when focusing another project (sidebar hop)', async () => {
    setupProject('/from')
    patchSession({ draftText: 'stay on from', selectedModel: 'sonnet' }, '/from')
    useChatStore.getState().ensureSession('/to')

    await useChatStore.getState().focusProject('/to')

    expect(useChatStore.getState().projectSessions['/from']._sessions[
      useChatStore.getState().projectSessions['/from']._activeSessionId!
    ].draftText).toBe('stay on from')
    const dest = useChatStore.getState().projectSessions['/to']
    expect(dest._sessions[dest._activeSessionId!].draftText).toBe('')
  })

  it('carries the unsent composer when the new-session picker asks it to', async () => {
    setupProject('/from')
    patchSession({ draftText: 'come with me', selectedModel: 'opus' }, '/from')
    useChatStore.getState().ensureSession('/to')

    await useChatStore.getState().focusProject('/to', { carryOpenDraft: true })

    const dest = useChatStore.getState().projectSessions['/to']
    expect(dest._sessions[dest._activeSessionId!].draftText).toBe('come with me')
    expect(dest._sessions[dest._activeSessionId!].selectedModel).toBe('opus')
  })

  it('atomically carries an empty-text chosen ACP harness across projects and activates the carried session', async () => {
    seedGrokAcpCache({ selectedAgentId: 'grok-build' })
    setupProject('/from')
    patchSession({
      draftText: '',
      preferredProvider: 'acp-grok',
      sessionProvider: 'acp-grok',
      acpAgentId: 'grok-build',
      harnessUserChosen: true,
    }, '/from')
    useChatStore.getState().ensureSession('/to')
    const oldToSid = activeProjectState('/to')._activeSessionId!
    patchSession({
      messages: [userMsg('u-existing', 'claude')],
      preferredProvider: 'claude',
      sessionProvider: 'claude',
    }, '/to')

    await useChatStore.getState().focusProject('/to', { carryOpenDraft: true })

    const dest = useChatStore.getState().projectSessions['/to']
    const carriedSid = dest._activeSessionId!
    expect(carriedSid).not.toBe(oldToSid)
    expect(dest._sessions[carriedSid]).toMatchObject({
      preferredProvider: 'acp-grok',
      sessionProvider: 'acp-grok',
      acpAgentId: 'grok-build',
      harnessUserChosen: true,
      _historyHydrated: true,
    })
    expect(dest._sessions[carriedSid].acpModels.map((m) => m.id)).toEqual(['grok-4.5', 'grok-4.20'])
    expect(mockWindowAgent.activateSession).toHaveBeenCalledWith('/to', carriedSid, '/to')
    expect(saveDraft).not.toHaveBeenCalled()
  })

  it('carries onto a fresh session instead of copying the destination\'s started conversation', async () => {
    setupProject('/from')
    patchSession({ draftText: 'new work' }, '/from')
    useChatStore.getState().ensureSession('/to')
    const startedSid = activeProjectState('/to')._activeSessionId!
    patchSession({
      messages: [userMsg('u-existing')],
      status: 'streaming',
      _title: 'Review the bot feature',
      _parentSessionId: 'parent',
      _gitBranch: 'feature',
    }, '/to')

    await useChatStore.getState().focusProject('/to', { carryOpenDraft: true })

    const dest = useChatStore.getState().projectSessions['/to']
    const carriedSid = dest._activeSessionId!
    expect(carriedSid).not.toBe(startedSid)
    expect(dest._sessions[carriedSid]).toMatchObject({
      draftText: 'new work',
      messages: [],
      status: 'idle',
      _title: null,
      _gitBranch: null,
    })
    expect(dest._sessions[carriedSid]._parentSessionId).toBeFalsy()
    expect(dest._sessions[startedSid]._title).toBe('Review the bot feature')
  })

  it('marks harnessUserChosen and clears rateLimitInfo when manually switching ACP agents on an empty draft', () => {
    setupProject()
    patchSession({
      preferredProvider: 'acp-grok',
      sessionProvider: 'acp-grok',
      acpAgentId: 'grok-build',
      harnessUserChosen: false,
      rateLimitInfo: { status: 'allowed_warning', utilization: 0.9 },
    })

    useChatStore.getState().setAcpAgentId('antigravity', { userChosen: true })

    expect(activeSession()).toMatchObject({
      acpAgentId: 'antigravity',
      harnessUserChosen: true,
      rateLimitInfo: null,
    })
  })

  it('switches directly from a remote session to a warm local target session without exposing or activating the prior local session', async () => {
    const localPath = '/local-repo'
    const remotePath = 'remote:env-1:/work/repo'
    useChatStore.getState().ensureSession(localPath)
    useChatStore.setState((s) => ({
      projectSessions: {
        ...s.projectSessions,
        [localPath]: {
          ...s.projectSessions[localPath]!,
          _activeSessionId: 'ses-a',
          _sessions: {
            'ses-a': {
              ...s.projectSessions[localPath]!._sessions[s.projectSessions[localPath]!._activeSessionId!]!,
              messages: [userMsg('msg-a')],
              sessionProvider: 'claude',
              preferredProvider: 'claude',
              _worktreePath: '/wt/a',
              _historyHydrated: true,
            },
            'ses-b': {
              ...s.projectSessions[localPath]!._sessions[s.projectSessions[localPath]!._activeSessionId!]!,
              messages: [userMsg('msg-b')],
              sessionProvider: 'claude',
              preferredProvider: 'claude',
              _worktreePath: '/wt/b',
              _historyHydrated: true,
            },
          },
        },
      },
    }))
    useChatStore.getState().ensureSession(remotePath)
    useChatStore.setState((s) => ({
      activeProject: remotePath,
      projectSessions: {
        ...s.projectSessions,
        [remotePath]: {
          ...s.projectSessions[remotePath]!,
          _activeSessionId: 'ses-c',
          _sessions: {
            'ses-c': {
              ...s.projectSessions[remotePath]!._sessions[s.projectSessions[remotePath]!._activeSessionId!]!,
              messages: [userMsg('msg-c')],
              status: 'streaming',
              hostSessionOwned: true,
              _historyHydrated: true,
            },
          },
        },
      },
    }))

    mockWindowAgent.activateSession.mockClear()
    mockWindowAgent.parkSession.mockClear()
    mockSetActiveWorktree.mockClear()
    const observed: Array<[string | null, string | null]> = []
    const unsub = useChatStore.subscribe((state) => {
      const sid = state.activeProject ? state.projectSessions[state.activeProject]?._activeSessionId ?? null : null
      observed.push([state.activeProject, sid])
    })

    try {
      await useChatStore.getState().focusProject(localPath, { targetSessionId: 'ses-b' })
      await useChatStore.getState().switchSession('ses-b')
    } finally {
      unsub()
    }

    expect(observed).not.toContainEqual([localPath, 'ses-a'])
    expect(observed.at(-1)).toEqual([localPath, 'ses-b'])
    expect(mockWindowAgent.activateSession).not.toHaveBeenCalledWith(localPath, 'ses-a', expect.anything())
    expect(mockWindowAgent.activateSession).toHaveBeenCalledTimes(1)
    expect(mockWindowAgent.activateSession).toHaveBeenCalledWith(localPath, 'ses-b', '/wt/b')
    expect(mockWindowAgent.parkSession).not.toHaveBeenCalled()
    expect(mockSetActiveWorktree).not.toHaveBeenCalledWith(localPath, '/wt/a')
    expect(mockSetActiveWorktree).toHaveBeenCalledWith(localPath, '/wt/b')
    expect(useChatStore.getState()._previousFocusedSession).toEqual({
      projectPath: remotePath,
      sessionId: 'ses-c',
    })
  })

  it('restores a cold local target session before committing activeProject so the prior local session never flashes', async () => {
    const localPath = '/local-cold'
    const remotePath = 'remote:env-1:/work/repo'
    useChatStore.getState().ensureSession(localPath)
    useChatStore.setState((s) => ({
      projectSessions: {
        ...s.projectSessions,
        [localPath]: {
          ...s.projectSessions[localPath]!,
          _activeSessionId: 'ses-a',
          _sessions: {
            'ses-a': {
              ...s.projectSessions[localPath]!._sessions[s.projectSessions[localPath]!._activeSessionId!]!,
              messages: [userMsg('msg-a')],
              sessionProvider: 'claude',
              preferredProvider: 'claude',
              _historyHydrated: true,
            },
          },
        },
      },
    }))
    useChatStore.getState().ensureSession(remotePath)
    useChatStore.setState((s) => ({
      activeProject: remotePath,
      projectSessions: {
        ...s.projectSessions,
        [remotePath]: {
          ...s.projectSessions[remotePath]!,
          _activeSessionId: 'ses-c',
          _sessions: {
            'ses-c': {
              ...s.projectSessions[remotePath]!._sessions[s.projectSessions[remotePath]!._activeSessionId!]!,
              messages: [userMsg('msg-c')],
              hostSessionOwned: true,
              _historyHydrated: true,
            },
          },
        },
      },
    }))

    mockLoadStoredSession.mockClear()
    mockLoadStoredSession.mockResolvedValueOnce({
      messages: [userMsg('msg-b-cold')],
      totalCostUsd: 0,
      contextTokens: 0,
      gitBranch: null,
      worktreePath: null,
      provider: 'claude',
      apiProviderId: null,
      acpAgentId: null,
      title: 'Cold B',
    })
    mockWindowAgent.activateSession.mockClear()

    const observed: Array<{ project: string | null; sid: string | null; msgCount: number }> = []
    const unsub = useChatStore.subscribe((state) => {
      const proj = state.activeProject ? state.projectSessions[state.activeProject] : null
      const sid = proj?._activeSessionId ?? null
      const msgCount = sid ? proj?._sessions[sid]?.messages.length ?? 0 : 0
      observed.push({ project: state.activeProject, sid, msgCount })
    })

    try {
      await useChatStore.getState().focusProject(localPath, { targetSessionId: 'ses-b' })
      await useChatStore.getState().switchSession('ses-b')
    } finally {
      unsub()
    }

    expect(observed.some((entry) => entry.project === localPath && entry.sid === 'ses-a')).toBe(false)
    expect(observed.some((entry) => entry.project === localPath && entry.sid === 'ses-b' && entry.msgCount === 0)).toBe(false)
    expect(observed.at(-1)).toEqual({ project: localPath, sid: 'ses-b', msgCount: 1 })
    expect(mockLoadStoredSession).toHaveBeenCalledTimes(1)
    expect(mockWindowAgent.activateSession).toHaveBeenCalledTimes(1)
    expect(mockWindowAgent.activateSession).toHaveBeenCalledWith(localPath, 'ses-b', localPath)
  })

  it('switches directly from local to a remote target session without flashing or following the prior remote session', async () => {
    const localPath = '/local-src'
    const remotePath = 'remote:env-1:/work/repo'
    useChatStore.getState().ensureSession(remotePath)
    useChatStore.setState((s) => ({
      projectSessions: {
        ...s.projectSessions,
        [remotePath]: {
          ...s.projectSessions[remotePath]!,
          _activeSessionId: 'ses-c',
          _sessions: {
            'ses-c': {
              ...s.projectSessions[remotePath]!._sessions[s.projectSessions[remotePath]!._activeSessionId!]!,
              messages: [userMsg('msg-c')],
              hostSessionOwned: true,
              _historyHydrated: true,
            },
          },
        },
      },
    }))
    useChatStore.getState().ensureSession(localPath)
    useChatStore.setState({ activeProject: localPath })

    mockWindowAgent.activateSession.mockClear()
    mockWindowEnvironment.resumeRemoteSessionEvents.mockClear()
    const observed: Array<[string | null, string | null]> = []
    const unsub = useChatStore.subscribe((state) => {
      const sid = state.activeProject ? state.projectSessions[state.activeProject]?._activeSessionId ?? null : null
      observed.push([state.activeProject, sid])
    })

    try {
      await useChatStore.getState().focusProject(remotePath, { targetSessionId: 'ses-d' })
    } finally {
      unsub()
    }

    expect(observed).not.toContainEqual([remotePath, 'ses-c'])
    expect(observed.at(-1)).toEqual([remotePath, 'ses-d'])
    expect(mockWindowEnvironment.resumeRemoteSessionEvents).not.toHaveBeenCalled()
    expect(mockWindowAgent.activateSession).not.toHaveBeenCalled()
  })
})

describe('resetSessionImpl', () => {
  it('mints a session and saves the composer as a draft when New Session is hit on unsent text', async () => {
    setupProject()
    patchSession({ draftText: 'half-written prompt' })
    const beforeSid = activeProjectState()._activeSessionId

    await useChatStore.getState().resetSession()

    expect(activeProjectState()._activeSessionId).not.toBe(beforeSid)
    expect(activeSession().draftText).toBe('')
    expect(saveDraft).toHaveBeenCalledWith(
      'local',
      expect.objectContaining({ text: 'half-written prompt', originSessionId: beforeSid }),
    )
  })

  it('mints a session and saves the draft when the composer holds only attachments', async () => {
    setupProject()
    patchSession({
      draftText: '',
      attachments: [{ name: 'shot.png', mimeType: 'image/png', base64: 'AAAA' }],
    })
    const beforeSid = activeProjectState()._activeSessionId

    await useChatStore.getState().resetSession()

    expect(activeProjectState()._activeSessionId).not.toBe(beforeSid)
    expect(activeSession().attachments).toEqual([])
    expect(saveDraft).toHaveBeenCalled()
  })

  it('is a no-op on a pristine idle session (no messages, no worktree, not remote)', async () => {
    setupProject()
    const beforeSid = activeProjectState()._activeSessionId

    await useChatStore.getState().resetSession()

    expect(activeProjectState()._activeSessionId).toBe(beforeSid)
    expect(mockWindowEnvironment.callSession).not.toHaveBeenCalled()
    expect(mockWindowAgent.parkSession).not.toHaveBeenCalled()
    expect(mockClearWorktree).not.toHaveBeenCalled()
  })

  it('mints a uuid-style sid when the session provider is codex', async () => {
    setupProject()
    patchSession({
      sessionProvider: 'codex',
      preferredProvider: 'codex',
      messages: [userMsg('u1', 'codex')],
    })
    const oldSid = activeProjectState()._activeSessionId

    await useChatStore.getState().resetSession()

    const newSid = activeProjectState()._activeSessionId
    expect(newSid).not.toBe(oldSid)
    expect(newSid).toMatch(/^[0-9a-f-]{36}$/)
    expect(activeSession().sessionProvider).toBe('codex')
  })

  it('creates a new session when an otherwise empty Codex session has voice history', async () => {
    setupProject()
    patchSession({
      sessionProvider: 'codex',
      preferredProvider: 'codex',
      messages: [],
    })
    const oldSid = activeProjectState()._activeSessionId!
    useCodexRealtimeViewStore.getState().setTimeline(oldSid, {
      segments: [{
        id: 'voice-1',
        realtimeSessionId: 'rt-1',
        role: 'user',
        text: 'hello',
      }],
      threadMessages: [],
      activeRealtimeSessionId: null,
      hasTimeline: true,
    })

    await useChatStore.getState().resetSession()

    expect(activeProjectState()._activeSessionId).not.toBe(oldSid)
    expect(activeSession().sessionProvider).toBe('codex')
    expect(mockWindowEnvironment.callSession).toHaveBeenCalledWith('local', oldSid, 'session.reset', {})
  })

  it('mints a uuid-style sid for claude provider sessions', async () => {
    setupProject()
    patchSession({
      sessionProvider: 'claude',
      preferredProvider: 'claude',
      messages: [userMsg('u1', 'claude')],
    })
    const oldSid = activeProjectState()._activeSessionId

    await useChatStore.getState().resetSession()

    const newSid = activeProjectState()._activeSessionId!
    expect(newSid).not.toBe(oldSid)
    expect(newSid).toMatch(/^[0-9a-f-]{36}$/)
    expect(mockWindowEnvironment.callSession).toHaveBeenCalledWith('local', oldSid, 'session.reset', { newSessionId: newSid })
    expect(mockClearWorktree).toHaveBeenCalledWith(PATH)
    // Do not fork activity dock layout (shared terminal/browser panel ids).
    expect(mockSeedFromCurrent).not.toHaveBeenCalled()
  })

  it('hydrates Grok models from ACP cache when creating a new session from an old Grok session', async () => {
    setupProject()
    seedGrokAcpCache()
    // Claude catalog is usually warm; ensure it cannot overwrite the Grok selection.
    setClaudeResources({
      models: [
        { id: 'claude-sonnet-4', name: 'Sonnet', description: '', isDefault: true } as ModelOption,
      ],
    })
    patchSession({
      sessionProvider: 'acp-grok',
      preferredProvider: 'acp-grok',
      acpAgentId: 'grok-build',
      selectedModel: 'grok-4.5',
      acpModels: [{ id: 'grok-4.5', name: 'Grok 4.5', description: '' }],
      acpModelsStatus: 'ready',
      acpModes: [
        { id: 'low', name: 'Low', description: '' },
        { id: 'high', name: 'High', description: '' },
      ],
      acpModeConfigId: null,
      selectedAcpModeId: 'high',
      acpModesStatus: 'ready',
      messages: [userMsg('u1', 'claude')],
    })
    const oldSid = activeProjectState()._activeSessionId

    await useChatStore.getState().resetSession()

    const newSid = activeProjectState()._activeSessionId
    expect(newSid).not.toBe(oldSid)
    const sess = activeSession()
    expect(sess.sessionProvider).toBe('acp-grok')
    expect(sess.preferredProvider).toBe('acp-grok')
    expect(sess.acpAgentId).toBe('grok-build')
    expect(sess.acpModels.map((m) => m.id)).toEqual(['grok-4.5', 'grok-4.20'])
    expect(sess.selectedModel).toBe('grok-4.5')
    expect(sess.selectedModel).not.toBe('claude-sonnet-4')
    expect(sess.acpModelsStatus).toBe('ready')
    expect(sess.acpModes.map((m) => m.id)).toEqual(['low', 'high'])
    expect(sess.acpModeConfigId).toBeNull()
    expect(sess.selectedAcpModeId).toBe('high')
    expect(sess.acpModesStatus).toBe('ready')
    expect(sess.messages).toEqual([])
  })

  it('falls back to harness selectedAgentId when previous ACP session has no acpAgentId', async () => {
    setupProject()
    seedGrokAcpCache({ selectedAgentId: 'grok-build' })
    patchSession({
      sessionProvider: 'acp-grok',
      preferredProvider: 'acp-grok',
      acpAgentId: null,
      selectedModel: '',
      acpModels: [],
      acpModelsStatus: 'idle',
      messages: [userMsg('u1', 'claude')],
    })

    await useChatStore.getState().resetSession()

    const sess = activeSession()
    expect(sess.acpAgentId).toBe('grok-build')
    expect(sess.acpModels.map((m) => m.id)).toEqual(['grok-4.5', 'grok-4.20'])
    expect(sess.selectedModel).toBe('grok-4.5')
    expect(sess.acpModelsStatus).toBe('ready')
  })
})

describe('resetSessionForWorktreeSwitchImpl', () => {
  it('creates a fresh session bound to the supplied wtPath + gitBranch', () => {
    setupProject()
    useChatStore.getState().resetSessionForWorktreeSwitch(PATH, { wtPath: '/wt', gitBranch: 'feat' })

    const sess = activeSession()
    expect(sess.cwd).toBe('/wt')
    expect(sess._worktreePath).toBe('/wt')
    expect(sess._gitBranch).toBe('feat')
    // New sessions must not inherit activity dock layout (shared terminal ids).
    expect(mockSeedFromCurrent).not.toHaveBeenCalled()
  })

  it("applies the harness's own configured permission mode when set", () => {
    setupProject()
    patchSession({ messages: [userMsg('u1', 'claude')] })
    defaultPrefsCache.agentPreference = agentPreferenceWith({ claude: 'plan' })

    useChatStore.getState().resetSessionForWorktreeSwitch(PATH, { wtPath: '/wt2', gitBranch: null })

    expect(activeSession().permissionMode).toBe('plan')
    expect(activeSession()._worktreePath).toBe('/wt2')
    expect(activeSession()._gitBranch).toBeNull()
  })

  it('keeps harness/model on an unsent session and only rebinds the worktree', () => {
    setupProject()
    const sid = activeProjectState()._activeSessionId
    patchSession({
      sessionProvider: 'claude',
      preferredProvider: 'claude',
      selectedModel: 'sonnet',
      modelUserChosen: true,
      permissionMode: 'dontAsk',
    })

    useChatStore.getState().resetSessionForWorktreeSwitch(PATH, { wtPath: '/wt', gitBranch: 'feat' })

    const sess = activeSession()
    expect(activeProjectState()._activeSessionId).toBe(sid)
    expect(sess.selectedModel).toBe('sonnet')
    expect(sess.permissionMode).toBe('dontAsk')
    expect(sess._worktreePath).toBe('/wt')
    expect(sess._gitBranch).toBe('feat')
    expect(sess.cwd).toBe('/wt')
  })

  it('inherits the codex provider from the current session instead of defaulting to claude', () => {
    setupProject()
    patchSession({ sessionProvider: 'codex', preferredProvider: 'codex', messages: [userMsg('u1', 'codex')] })

    useChatStore.getState().resetSessionForWorktreeSwitch(PATH, { wtPath: '/wt', gitBranch: 'feat' })

    const sess = activeSession()
    expect(sess.preferredProvider).toBe('codex')
    expect(sess.sessionProvider).toBe('codex')
    expect(activeProjectState()._activeSessionId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('keeps claude for a claude-provider session', () => {
    setupProject()
    patchSession({ sessionProvider: 'claude', preferredProvider: 'claude', messages: [userMsg('u1', 'claude')] })

    useChatStore.getState().resetSessionForWorktreeSwitch(PATH, { wtPath: '/wt', gitBranch: null })

    const sess = activeSession()
    expect(sess.preferredProvider).toBe('claude')
    expect(activeProjectState()._activeSessionId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('hydrates Grok models from ACP cache when switching worktree from a Grok session', () => {
    setupProject()
    seedGrokAcpCache()
    patchSession({
      sessionProvider: 'acp-grok',
      preferredProvider: 'acp-grok',
      acpAgentId: 'grok-build',
      selectedModel: 'grok-4.20',
      acpModels: [{ id: 'grok-4.20', name: 'Grok 4.20', description: '' }],
      acpModelsStatus: 'ready',
      messages: [userMsg('u1', 'claude')],
    })

    useChatStore.getState().resetSessionForWorktreeSwitch(PATH, { wtPath: '/wt', gitBranch: 'feat' })

    const sess = activeSession()
    expect(sess.sessionProvider).toBe('acp-grok')
    expect(sess.acpAgentId).toBe('grok-build')
    expect(sess.acpModels.map((m) => m.id)).toEqual(['grok-4.5', 'grok-4.20'])
    expect(sess.selectedModel).toBe('grok-4.20')
    expect(sess.acpModelsStatus).toBe('ready')
    expect(sess._worktreePath).toBe('/wt')
  })
})

describe('ensureSessionImpl slashCommands', () => {
  it('seeds project slashCommands from cached Claude harness resources', () => {
    setClaudeResources({
      slashCommands: [
        { name: 'compact', description: 'Compact context', argumentHint: '', isSkill: false },
      ],
      skills: [
        { name: 'tdd', description: 'TDD skill', argumentHint: '', isSkill: true },
      ],
    })

    setupProject()

    const names = activeProjectState().slashCommands.map((c) => c.name)
    expect(names).toContain('compact')
    expect(names).toContain('tdd')
    expect(names).toContain('clear')
  })
})

describe('setPreferredProviderImpl', () => {
  it.each([
    ['claude', 'codex', 'claude-account:cli'],
    ['codex', 'claude', 'codex-account:cli'],
    ['claude', 'acp-grok', 'shared-key'],
  ] as const)('drops the %s provider binding when switching an empty draft to %s', (source, provider, apiProviderId) => {
    setupProject()
    patchSession({ sessionProvider: source, preferredProvider: source, apiProviderId })
    const sid = activeProjectState()._activeSessionId!

    useChatStore.getState().setPreferredProvider(provider)

    expect(activeSession().apiProviderId).toBeNull()
    expect(sessionTurnRequest(useChatStore.getState(), PATH, sid, {
      text: 'Start the task', clientMessageId: 'first-turn', firstTurn: true,
    })).not.toHaveProperty('apiProviderId')
  })

  it('refuses an automatic default reset after main owns the empty session', () => {
    setupProject()
    patchSession({ sessionProvider: 'claude', preferredProvider: 'claude', hostSessionOwned: true, harnessUserChosen: false })
    useChatStore.getState().setPreferredProvider('codex', { userChosen: false })
    expect(activeProjectState()._sessions[activeProjectState()._activeSessionId!]).toMatchObject({ sessionProvider: 'claude', preferredProvider: 'claude' })
    expect(mockWindowEnvironment.callSession).not.toHaveBeenCalled()
  })

  it('still permits a manual harness selection on a host-owned empty session', () => {
    setupProject()
    patchSession({ sessionProvider: 'claude', preferredProvider: 'claude', hostSessionOwned: true })
    useChatStore.getState().setPreferredProvider('codex', { userChosen: true })
    expect(activeProjectState()._sessions[activeProjectState()._activeSessionId!]).toMatchObject({ preferredProvider: 'codex', harnessUserChosen: true })
  })
  it('is a no-op when sessionProvider already matches the requested provider', () => {
    setupProject()
    patchSession({ sessionProvider: 'claude', preferredProvider: 'claude', contextTokens: 1359 })
    const beforeSid = activeProjectState()._activeSessionId

    useChatStore.getState().setPreferredProvider('claude')

    expect(activeProjectState()._activeSessionId).toBe(beforeSid)
    expect(activeSession().contextTokens).toBe(1359)
    expect(mockSeedFromCurrent).not.toHaveBeenCalled()
  })

  it.each(['claude', 'codex', 'opencode', 'cursor', 'dsh', 'acp-grok'] as const)(
    'drops prior runtime usage and cached breakdown when switching an empty draft to %s',
    (provider) => {
      setupProject()
      const source = provider === 'acp-grok' ? 'codex' : 'acp-grok'
      const codexUsage = {
        totalInputTokens: 1359, totalCachedInputTokens: 0, totalOutputTokens: 10,
        lastInputTokens: 1359, lastCachedInputTokens: 0, lastOutputTokens: 10,
        reasoningOutputTokens: 0, contextWindow: 500_000,
      }
      patchSession({
        sessionProvider: source,
        preferredProvider: source,
        contextTokens: 1359,
        contextWindow: 500_000,
        detailedUsage: { totalTokens: 2000, maxTokens: 500_000, percentage: 0, model: 'grok', categories: [] },
        totalCostUsd: 0.01,
        streamingTokens: { input: 1359, output: 10 },
        codexUsageSnapshot: codexUsage,
        codexTurnLastUsage: codexUsage,
      })
      const sid = activeProjectState()._activeSessionId

      useChatStore.getState().setPreferredProvider(provider)

      expect(activeProjectState()._activeSessionId).toBe(sid)
      expect(activeSession()).toMatchObject({
        sessionProvider: provider,
        contextTokens: 0,
        contextWindow: null,
        detailedUsage: null,
        totalCostUsd: 0,
        streamingTokens: { input: 0, output: 0 },
        codexUsageSnapshot: null,
        codexTurnLastUsage: null,
      })
    },
  )

  it('preserves usage when a harness switch is rejected on a conversation with messages', () => {
    setupProject()
    patchSession({ sessionProvider: 'claude', preferredProvider: 'claude', messages: [userMsg('u1')], contextTokens: 1359 })

    useChatStore.getState().setPreferredProvider('codex')

    expect(activeSession()).toMatchObject({ sessionProvider: 'claude', contextTokens: 1359 })
    expect(mockWindowEnvironment.callSession).not.toHaveBeenCalled()
  })

  it('keeps the same session id when switching harness on an empty draft', () => {
    setupProject()
    setCodexResources({
      models: [{ id: 'gpt-5-high', name: 'GPT-5', description: '', isDefault: true } as ModelOption],
    })
    const oldSid = activeProjectState()._activeSessionId

    useChatStore.getState().setPreferredProvider('codex')

    const newSid = activeProjectState()._activeSessionId
    expect(newSid).toBe(oldSid)
    expect(activeSession().sessionProvider).toBe('codex')
    expect(activeSession().preferredProvider).toBe('codex')
    expect(mockSeedFromCurrent).not.toHaveBeenCalled()
    // Dispose any prior runtime under the shared draft id through its host.
    expect(mockWindowEnvironment.callSession).toHaveBeenCalledWith('local', oldSid, 'session.reset', {})
  })

  it('clears providerSessionId and resets the runtime when switching empty draft harness', () => {
    setupProject()
    patchSession({
      sessionProvider: 'acp-grok',
      preferredProvider: 'acp-grok',
      _providerSessionId: '019fa-stale',
      status: 'idle',
    })
    const sid = activeProjectState()._activeSessionId
    mockWindowEnvironment.callSession.mockClear()

    useChatStore.getState().setPreferredProvider('claude')

    expect(activeProjectState()._activeSessionId).toBe(sid)
    expect(activeSession()._providerSessionId).toBeNull()
    expect(activeSession().sessionProvider).toBe('claude')
    expect(mockWindowEnvironment.callSession).toHaveBeenCalledWith('local', sid, 'session.reset', {})
  })

  it('clears ACP selectedModel when switching back to claude', () => {
    setupProject()
    useChatStore.setState((s) => ({
      harnessResources: {
        ...s.harnessResources,
        claude: {
          models: [
            { id: 'claude-sonnet-4', name: 'Sonnet', description: '', isDefault: true } as ModelOption,
          ],
          account: {} as never,
          slashCommands: [],
          skills: [],
          commands: [],
          agents: [],
          outputStyles: [],
        },
      },
    }))
    patchSession({
      sessionProvider: 'acp-grok',
      preferredProvider: 'acp-grok',
      selectedModel: 'grok-4.5',
      modelUserChosen: true,
      acpModels: [{ id: 'grok-4.5', name: 'Grok 4.5', description: '' }],
      acpModelsStatus: 'ready',
    })

    useChatStore.getState().setPreferredProvider('claude')

    const sess = activeSession()
    expect(sess.sessionProvider).toBe('claude')
    expect(sess.selectedModel).toBe('claude-sonnet-4')
    expect(sess.modelUserChosen).toBe(false)
    expect(sess.acpModels).toEqual([])
    expect(sess.acpModelsStatus).toBe('idle')
  })

  it('rebuilds Claude slashCommands when switching back from ACP', () => {
    setClaudeResources({
      models: [
        { id: 'claude-sonnet-4', name: 'Sonnet', description: '', isDefault: true } as ModelOption,
      ],
      slashCommands: [
        { name: 'compact', description: 'Compact context', argumentHint: '', isSkill: false },
        { name: 'help', description: 'Help', argumentHint: '', isSkill: false },
      ],
      skills: [
        { name: 'tdd', description: 'TDD skill', argumentHint: '', isSkill: true },
      ],
      commands: [
        { name: 'release', description: 'Release cmd', argumentHint: '', isSkill: false },
      ],
    })
    useChatStore.setState({ initializedHarnesses: new Set(['claude']) })
    setupProject()
    useChatStore.setState((s) => {
      const proj = s.projectSessions[PATH]
      return {
        projectSessions: {
          ...s.projectSessions,
          [PATH]: { ...proj, slashCommands: [] },
        },
      }
    })
    expect(activeProjectState().slashCommands).toEqual([])
    patchSession({
      sessionProvider: 'acp-grok',
      preferredProvider: 'acp-grok',
      acpAgentId: 'opencode',
      acpSlashCommands: [{ name: 'web', description: 'ACP web', argumentHint: '', isSkill: false }],
      acpSlashCommandsStatus: 'ready',
    })

    useChatStore.getState().setPreferredProvider('claude')

    const names = activeProjectState().slashCommands.map((c) => c.name)
    expect(names).toContain('compact')
    expect(names).toContain('help')
    expect(names).toContain('tdd')
    expect(names).toContain('release')
    expect(names).toContain('clear')
    expect(names).not.toContain('web')
    expect(activeSession().sessionProvider).toBe('claude')
    expect(activeSession().acpSlashCommands).toEqual([])
  })

  it('hydrates OpenCode models from the opencode catalog when switching agents', () => {
    setupProject()
    useChatStore.setState((s) => ({
      harnessResources: {
        ...s.harnessResources,
        opencode: {
          models: [
            { id: 'openai/gpt-5.4', name: 'OpenAI/GPT-5.4', description: '' },
            { id: 'opencode/big-pickle', name: 'OpenCode Zen/Big Pickle', description: '', isDefault: true },
          ],
          agents: [],
          commands: [],
        },
      },
    }))
    patchSession({
      sessionProvider: 'acp-grok',
      preferredProvider: 'acp-grok',
      acpAgentId: 'grok-build',
      selectedModel: 'grok-4.5',
      acpModels: [{ id: 'grok-4.5', name: 'Grok 4.5', description: '' }],
      acpModelsStatus: 'ready',
    })

    useChatStore.getState().setAcpAgentId('opencode')

    const sess = activeSession()
    expect(sess.sessionProvider).toBe('opencode')
    expect(sess.preferredProvider).toBe('opencode')
    expect(sess.acpAgentId).toBeNull()
    expect(sess.contextTokens).toBe(0)
    expect(sess.contextWindow).toBeNull()
    expect(sess.selectedModel).toBe('opencode/big-pickle')
  })

  it('drops Grok initialization usage when an empty draft switches to Antigravity', () => {
    setupProject()
    patchSession({
      sessionProvider: 'acp-grok',
      preferredProvider: 'acp-grok',
      acpAgentId: 'grok-build',
      contextTokens: 1359,
      contextWindow: 500_000,
      detailedUsage: { totalTokens: 1359, maxTokens: 500_000, percentage: 0, model: 'grok', categories: [] },
      totalCostUsd: 0.01,
      _providerSessionId: 'grok-thread',
      selectedAcpContextWindow: 500_000,
    })
    const sid = activeProjectState()._activeSessionId!
    mockWindowEnvironment.callSession.mockClear()

    useChatStore.getState().setAcpAgentId('antigravity')

    expect(activeProjectState()._activeSessionId).toBe(sid)
    expect(activeSession()).toMatchObject({
      acpAgentId: 'antigravity',
      contextTokens: 0,
      contextWindow: null,
      detailedUsage: null,
      totalCostUsd: 0,
      _providerSessionId: null,
      selectedAcpContextWindow: null,
    })
    expect(mockWindowEnvironment.callSession).toHaveBeenCalledWith('local', sid, 'session.reset', {})

    useChatStore.getState().handleAgentEvent({
      type: 'message_usage',
      projectPath: PATH,
      sessionId: sid,
      messageId: 'acp_session_grok',
      inputTokens: 0,
      outputTokens: 0,
      contextTokens: 1359,
      contextWindow: 500_000,
    })
    expect(activeSession().contextTokens).toBe(0)
    expect(activeSession().contextWindow).toBeNull()

    useChatStore.getState().handleAgentEvent({
      type: 'acp_models',
      projectPath: PATH,
      sessionId: sid,
      models: [{ id: 'agy-1', name: 'Antigravity', description: '' }],
      selectedModelId: 'agy-1',
      configId: null,
      status: 'ready',
      agentId: 'antigravity',
    })
    useChatStore.getState().handleAgentEvent({
      type: 'message_usage',
      projectPath: PATH,
      sessionId: sid,
      messageId: 'acp_session_agy',
      inputTokens: 0,
      outputTokens: 0,
      contextTokens: 800,
      contextWindow: 200_000,
    })
    expect(activeSession().contextTokens).toBe(800)
    expect(activeSession().contextWindow).toBe(200_000)
  })

  it('keeps context usage when the ACP agent changes after the first message', () => {
    setupProject()
    patchSession({
      sessionProvider: 'acp-grok',
      preferredProvider: 'acp-grok',
      acpAgentId: 'grok-build',
      messages: [userMsg('u1')],
      contextTokens: 1359,
      contextWindow: 500_000,
      _providerSessionId: 'grok-thread',
    })
    mockWindowEnvironment.callSession.mockClear()

    useChatStore.getState().setAcpAgentId('antigravity')

    expect(activeSession()).toMatchObject({
      acpAgentId: 'antigravity',
      contextTokens: 1359,
      contextWindow: 500_000,
      _providerSessionId: 'grok-thread',
    })
    expect(mockWindowEnvironment.callSession).not.toHaveBeenCalled()
  })

  it('initializes DeepSeek and falls back to deepseek-v4-pro', async () => {
    setupProject()
    setDeepseekResources([
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', description: '' },
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', description: '' },
    ])
    patchSession({
      sessionProvider: 'claude',
      preferredProvider: 'claude',
      selectedModel: 'claude-sonnet-4',
    })

    useChatStore.getState().setPreferredProvider('dsh')

    await vi.waitFor(() => {
      expect(activeSession().selectedModel).toBe('deepseek-v4-pro')
    })
    expect(mockWindowAgent.prewarm).toHaveBeenCalledWith(
      PATH,
      expect.objectContaining({ provider: 'dsh', model: 'deepseek-v4-pro' }),
    )
  })

  it('preserves a DeepSeek model selected while resources initialize', async () => {
    setupProject()
    setDeepseekResources([
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', description: '' },
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', description: '' },
    ])
    patchSession({ sessionProvider: 'claude', preferredProvider: 'claude' })

    useChatStore.getState().setPreferredProvider('dsh')
    useChatStore.getState().setSelectedModel('deepseek-reasoner')

    await vi.waitFor(() => {
      expect(mockWindowAgent.prewarm).toHaveBeenCalled()
    })
    expect(activeSession().selectedModel).toBe('deepseek-reasoner')
  })
})


describe('clearMessagesImpl', () => {
  it('resets per-session state, frees subagent colors, and unwatches only this session\'s bash outputs', () => {
    setupProject()
    setupProject('/p-other')
    // make /p-test the active project
    useChatStore.setState({ activeProject: PATH })

    patchSession({
      messages: [{
        id: 'm1', role: 'assistant', status: 'complete', createdAt: '', providerId: 'claude',
        content: [
          { type: 'tool_use', toolUseId: 't-bash-1', toolName: 'BashOutput', input: '' } as never,
          { type: 'tool_use', toolUseId: 't-bash-2', toolName: 'BashOutput', input: '' } as never,
        ],
      }],
      totalCostUsd: 4.2,
      contextTokens: 1234,
      todos: { 1: { id: 1, content: 'x', status: 'pending' } as never },
      subagentColors: { agent1: 0 },
      _subagentColorsFree: [1, 2, 3],
    })
    useChatStore.setState({
      _bashOutputs: {
        't-bash-1': { content: 'hello', finished: false, outputPath: '/o1' },
        't-bash-2': { content: 'world', finished: true },
        't-other-session': { content: 'keep me', finished: false },
      },
    })

    useChatStore.getState().clearMessages()

    const sess = activeSession()
    expect(sess.messages).toEqual([])
    expect(sess.totalCostUsd).toBe(0)
    expect(sess.contextTokens).toBe(0)
    expect(sess.todos).toEqual({})
    expect(sess.subagentColors).toEqual({})
    expect(sess._subagentColorsFree.length).toBeGreaterThan(0)

    expect(mockWindowApp.unwatchBashOutput).toHaveBeenCalledWith('t-bash-1')
    expect(mockWindowApp.unwatchBashOutput).toHaveBeenCalledWith('t-bash-2')
    expect(mockWindowApp.unwatchBashOutput).toHaveBeenCalledTimes(2)

    const remaining = useChatStore.getState()._bashOutputs
    expect(remaining['t-bash-1']).toBeUndefined()
    expect(remaining['t-bash-2']).toBeUndefined()
    expect(remaining['t-other-session']).toBeDefined()
  })

  it('is a no-op when there is no active project', () => {
    useChatStore.getState().clearMessages()
    expect(mockWindowApp.unwatchBashOutput).not.toHaveBeenCalled()
  })
})

describe('disconnectRemoteSessionImpl', () => {
  it('clears the active remote session id from remoteSessions and dispatches IPC', () => {
    setupProject()
    const sid = activeProjectState()._activeSessionId!
    useChatStore.setState({ remoteSessions: { [PATH]: [sid] } })

    useChatStore.getState().disconnectRemoteSession()

    expect(mockWindowEnvironment.disconnectSessionController).toHaveBeenCalledWith(sid)
    expect(useChatStore.getState().remoteSessions).toEqual({})
  })
})
