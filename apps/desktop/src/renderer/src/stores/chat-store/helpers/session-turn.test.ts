/** @vitest-environment jsdom */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { selectionForNewSession } from '@superone/shared/session-location'

const worktreeState = vi.hoisted(() => ({ pendingBaseBranch: null as string | null, pendingMode: 'branch', pendingBranchName: 'voice', pendingCarryLocalChanges: false }))
const remoteNodes = vi.hoisted(() => ({ enabled: true }))

vi.mock('@/stores/app', () => ({
  useAppStore: {
    getState: () => ({
      experimentalRemoteNodesEnabled: remoteNodes.enabled,
      getWorktreeState: () => worktreeState,
      setActiveWorktree: vi.fn(),
      sandboxCapability: null,
    }),
  },
}))
vi.mock('@/stores/activity-view-state', () => ({
  useActivityViewStateStore: { getState: () => ({ seedFromCurrent: vi.fn() }) },
}))
vi.mock('@/stores/miniapp', () => ({
  useMiniAppStore: { getState: () => ({ apps: [], openApps: {} }), setState: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const getSession = vi.fn()
const createSession = vi.fn()
const removeSession = vi.fn()
const patchSessionSettings = vi.fn()
const listProjects = vi.fn()
const activateSession = vi.fn()
const getAppSettings = vi.fn().mockResolvedValue({ agentPreference: {} })
const getRemoteAgentSettings = vi.fn()
const probeRemoteSandbox = vi.fn()

vi.stubGlobal('window', {
  agent: {
    activateSession,
    resetSession: vi.fn().mockResolvedValue(undefined),
    parkSession: vi.fn().mockResolvedValue(undefined),
    prewarm: vi.fn().mockResolvedValue(undefined),
  },
  app: {
    trace: vi.fn(),
    getAppSettings,
  },
  environment: { getSession, createSession, removeSession, patchSessionSettings, listProjects, getRemoteAgentSettings, probeRemoteSandbox },
  dispatchEvent: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
})

const { useChatStore } = await import('../index')
const { createDefaultPerSessionState, createDefaultProjectState } = await import('../defaults')
const { prepareComposerSession } = await import('@/lib/prepare-composer-session')
const { ensureHostSession, sessionTurnRequest } = await import('./session-turn')
const { createSendWriteScope } = await import('./send-write-scope')
const { _resetDraftSessionMap, claimDraftForSession, getDraftIdForSession } = await import('./draft-promote')
const { useDraftsStore } = await import('@/stores/drafts')
const { selectVisibleDrafts } = await import('@/components/sidebar/draft-visibility')
const { _clearNodePrefsCache, _loadDefaultSessionPrefs, cacheNodePrefs, sessionDefaultsFor } = await import('./prefs-cache')
const { applyNodeAgentSettings } = await import('./agent-defaults')

type SessionPatch = Partial<ReturnType<typeof createDefaultPerSessionState>>

const LOCAL = '/proj'
const NODE = 'remote:env-1:/work/app'

const historyMessage = { id: 'u0', role: 'user' as const, status: 'complete' as const, content: [{ type: 'text' as const, text: 'earlier' }], createdAt: '', providerId: 'claude' as const }

function seed(path: string, sessionId: string, patch: SessionPatch = {}, projectPatch: Record<string, unknown> = {}) {
  const project = { ...createDefaultProjectState(), ...projectPatch }
  project._activeSessionId = sessionId
  project._sessions = { [sessionId]: { ...createDefaultPerSessionState(), ...patch } }
  useChatStore.setState({ projectSessions: { [path]: project }, activeProject: path, remoteSessions: {} })
}

function project(path: string) {
  return useChatStore.getState().projectSessions[path]
}

function ensure(path: string) {
  const scope = createSendWriteScope(useChatStore.setState, useChatStore.getState, path)
  return { scope, done: ensureHostSession(useChatStore.setState, useChatStore.getState, path, scope) }
}

/** A promise held open until the test releases it. */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

beforeEach(() => {
  useChatStore.setState({ projectSessions: {}, activeProject: null, remoteSessions: {}, disabledSkills: [] })
  worktreeState.pendingBaseBranch = null
  getSession.mockReset().mockResolvedValue(null)
  // This desktop's host keeps the draft's id; a node names its own.
  createSession.mockReset().mockImplementation(async (_connectionId: string, input: { selections?: { sessionId?: string } }) =>
    ({ sessionId: input.selections?.sessionId ?? 'node-new', title: null, lastActiveAt: '', messageCount: 0 }))
  removeSession.mockReset().mockResolvedValue(undefined)
  patchSessionSettings.mockReset().mockResolvedValue(undefined)
  listProjects.mockReset().mockImplementation(async (connectionId: string) => connectionId === 'local'
    ? [{ projectId: 'local-project', path: '/proj/' }]
    : [{ projectId: 'node-project', path: '/work/app' }])
  activateSession.mockReset().mockResolvedValue(undefined)
  _clearNodePrefsCache()
  // A node without readable settings stays unloaded unless a test says otherwise.
  getRemoteAgentSettings.mockReset().mockRejectedValue(new Error('settings.get unavailable'))
  probeRemoteSandbox.mockReset().mockRejectedValue(new Error('sandbox.probe unavailable'))
})

describe('ensureHostSession', () => {
  it('keeps the selected native agent when creating an OpenCode draft on a node', async () => {
    seed(NODE, 'draft-1', { preferredProvider: 'opencode', openCodeAgentId: 'plan' })
    await ensure(NODE).done
    expect(createSession).toHaveBeenCalledWith('env-1', expect.objectContaining({
      harnessId: 'opencode', settings: expect.objectContaining({ agent: 'plan' }),
    }))
  })

  it("creates a local draft on this desktop's host under the draft's id, with the draft's settings", async () => {
    seed(LOCAL, 'draft-1', {
      preferredProvider: 'claude',
      selectedModel: 'sonnet',
      selectedEffort: 'high',
      permissionMode: 'plan',
      _worktreePath: '/proj/.wt/a',
    })

    const { scope, done } = ensure(LOCAL)
    await expect(done).resolves.toBe('draft-1')

    expect(getSession).toHaveBeenCalledWith('local', 'draft-1')
    expect(createSession).toHaveBeenCalledWith('local', {
      projectId: 'local-project',
      harnessId: 'claude',
      settings: expect.objectContaining({ permissionMode: 'plan', model: 'sonnet', effort: 'high', ultracode: false }),
      cwd: '/proj/.wt/a',
      selections: { sessionId: 'draft-1' },
    })
    const p = project(LOCAL)
    expect(p._activeSessionId).toBe('draft-1')
    expect(Object.keys(p._sessions)).toEqual(['draft-1'])
    expect(p._sessions['draft-1']).toMatchObject({ hostSessionOwned: true, sessionProvider: 'claude', preferredProvider: 'claude' })
    expect(scope.target).toEqual({ projectPath: LOCAL, sessionId: 'draft-1' })
    expect(activateSession).toHaveBeenCalledWith(LOCAL, 'draft-1', '/proj/.wt/a')
    expect(removeSession).not.toHaveBeenCalled()
  })

  it("names an ACP agent in a local draft's selections", async () => {
    seed(LOCAL, 'draft-acp', { preferredProvider: 'acp-grok', acpAgentId: 'grok-build' })

    await ensure(LOCAL).done

    expect(createSession).toHaveBeenCalledWith('local', expect.objectContaining({
      harnessId: 'acp-grok',
      selections: { sessionId: 'draft-acp', acpAgentId: 'grok-build' },
    }))
  })

  it("creates a node draft under the node's own id and moves the store entry there", async () => {
    seed(NODE, 'draft-1', { preferredProvider: 'claude', draftText: 'kept', selectedModel: 'opus' })

    const { scope, done } = ensure(NODE)
    await expect(done).resolves.toBe('node-new')

    expect(getSession).toHaveBeenCalledWith('env-1', 'draft-1')
    expect(createSession).toHaveBeenCalledTimes(1)
    const [connectionId, input] = createSession.mock.calls[0]
    expect(connectionId).toBe('env-1')
    expect(input).toMatchObject({ projectId: 'node-project', harnessId: 'claude', settings: { model: 'opus' } })
    expect(input).not.toHaveProperty('selections')
    // Harness-specific settings only this desktop's host keeps.
    expect(input.settings).not.toHaveProperty('ultracode')

    const p = project(NODE)
    expect(p._activeSessionId).toBe('node-new')
    expect(Object.keys(p._sessions)).toEqual(['node-new'])
    expect(p._sessions['node-new']).toMatchObject({ draftText: 'kept', hostSessionOwned: true })
    expect(scope.target).toEqual({ projectPath: NODE, sessionId: 'node-new' })
    expect(removeSession).not.toHaveBeenCalled()
    expect(activateSession).toHaveBeenCalledWith(NODE, 'node-new', NODE)
  })

  it('keeps the composer draft hidden when a node names the session', async () => {
    _resetDraftSessionMap()
    const row = {
      id: 'draft-row',
      text: 'kept',
      docJson: null,
      attachments: [],
      projectPath: '/work/app',
      title: 'kept',
      harness: null,
      model: null,
      permissionMode: null,
      settings: {},
      originSessionId: 'draft-1',
      createdAt: '',
      updatedAt: '',
      controllerDeviceId: null,
    }
    useDraftsStore.setState({ byConnection: { 'env-1': [row] } })
    seed(NODE, 'draft-1', { preferredProvider: 'claude', draftText: 'kept', draftId: null })
    try {
      await ensure(NODE).done

      const session = project(NODE)._sessions['node-new']
      expect(getDraftIdForSession('node-new')).toBe('draft-row')
      expect(getDraftIdForSession('draft-1')).toBeUndefined()
      expect(session.draftId).toBe('draft-row')
      expect(selectVisibleDrafts([row], {
        activeSessionId: 'node-new',
        activeDraftId: session.draftId,
        resumingDraftId: null,
      })).toEqual([])
    } finally {
      _resetDraftSessionMap()
      useDraftsStore.setState({ byConnection: {} })
    }
  })

  it('moves an autosaved draft id onto the session the node created', async () => {
    _resetDraftSessionMap()
    claimDraftForSession('draft-1', 'autosaved')
    seed(NODE, 'draft-1', { preferredProvider: 'claude', draftId: null })
    try {
      await ensure(NODE).done
      expect(project(NODE)._sessions['node-new'].draftId).toBe('autosaved')
      expect(getDraftIdForSession('draft-1')).toBeUndefined()
    } finally {
      _resetDraftSessionMap()
    }
  })

  it('removes an empty local session on another harness before creating its replacement under the same id', async () => {
    seed(LOCAL, 'sid-1', { preferredProvider: 'claude' })
    getSession.mockResolvedValueOnce({ sessionId: 'sid-1', harnessId: 'codex' })
    const removal = deferred<void>()
    removeSession.mockReturnValueOnce(removal.promise)

    const { done } = ensure(LOCAL)
    await vi.waitFor(() => expect(removeSession).toHaveBeenCalledWith('local', 'sid-1'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The host keeps the draft's id, so the prewarmed runtime must be gone first.
    expect(createSession).not.toHaveBeenCalled()

    removal.resolve()
    await expect(done).resolves.toBe('sid-1')
    expect(createSession).toHaveBeenCalledWith('local', expect.objectContaining({ harnessId: 'claude', selections: { sessionId: 'sid-1' } }))
    expect(project(LOCAL)._activeSessionId).toBe('sid-1')
  })

  it('replaces an empty node session on another harness with a new one and removes the old', async () => {
    seed(NODE, 'node-old', { preferredProvider: 'claude' })
    getSession.mockResolvedValueOnce({ sessionId: 'node-old', harnessId: 'codex' })

    await expect(ensure(NODE).done).resolves.toBe('node-new')

    expect(createSession).toHaveBeenCalledWith('env-1', expect.objectContaining({ harnessId: 'claude' }))
    expect(removeSession).toHaveBeenCalledWith('env-1', 'node-old')
    expect(createSession.mock.invocationCallOrder[0]).toBeLessThan(removeSession.mock.invocationCallOrder[0])
    const p = project(NODE)
    expect(p._activeSessionId).toBe('node-new')
    expect(Object.keys(p._sessions)).toEqual(['node-new'])
  })

  it('keeps an empty session the host already runs on the same harness and syncs unsent draft settings', async () => {
    seed(NODE, 'node-live', { preferredProvider: 'claude', selectedModel: 'claude-opus-4-6', selectedEffort: 'high', permissionMode: 'acceptEdits' })
    getSession.mockResolvedValueOnce({ sessionId: 'node-live', harnessId: 'claude' })

    await expect(ensure(NODE).done).resolves.toBe('node-live')

    expect(createSession).not.toHaveBeenCalled()
    expect(removeSession).not.toHaveBeenCalled()
    expect(patchSessionSettings).toHaveBeenCalledWith('env-1', 'node-live', expect.objectContaining({
      model: 'claude-opus-4-6',
      effort: 'high',
      permissionMode: 'acceptEdits',
    }))
    expect(project(NODE)._sessions['node-live'].hostSessionOwned).toBe(true)
  })

  it('always creates a continuation, replacing an empty runtime under its id, and names the session it continues', async () => {
    seed(LOCAL, 'next', { preferredProvider: 'claude', continuesFrom: 'old' })
    getSession.mockResolvedValueOnce({ sessionId: 'next', harnessId: 'claude' })

    await expect(ensure(LOCAL).done).resolves.toBe('next')

    expect(removeSession).toHaveBeenCalledWith('local', 'next')
    expect(createSession).toHaveBeenCalledWith('local', expect.objectContaining({ continuesFrom: 'old', selections: { sessionId: 'next' } }))
    expect(project(LOCAL)._sessions.next.continuesFrom).toBeNull()
  })

  it('neither looks up nor creates a session that has carried a turn', async () => {
    seed(LOCAL, 'sid-history', { sessionProvider: 'claude', messages: [historyMessage] })

    await expect(ensure(LOCAL).done).resolves.toBe('sid-history')

    expect(getSession).not.toHaveBeenCalled()
    expect(createSession).not.toHaveBeenCalled()
    expect(listProjects).not.toHaveBeenCalled()
    expect(project(LOCAL)._sessions['sid-history'].hostSessionOwned).toBe(true)
    expect(activateSession).toHaveBeenCalledWith(LOCAL, 'sid-history', LOCAL)
  })

  it('still materializes a node draft whose only row is an optimistic local bubble', async () => {
    seed(NODE, 'draft-1', {
      preferredProvider: 'claude',
      messages: [{ ...historyMessage, id: 'u-local', providerId: 'local' }],
    })

    await expect(ensure(NODE).done).resolves.toBe('node-new')

    expect(getSession).toHaveBeenCalledWith('env-1', 'draft-1')
    expect(createSession).toHaveBeenCalledTimes(1)
    expect(project(NODE)._sessions['node-new'].messages.map((message) => message.id)).toEqual(['u-local'])
  })

  it('explains a create the host refuses because the harness is not ready', async () => {
    seed(NODE, 'draft-1', { preferredProvider: 'claude' })
    createSession.mockRejectedValueOnce(new Error('harness not ready: claude'))

    await expect(ensure(NODE).done).rejects.toThrow(
      'The claude harness is not ready where this session runs. Enable it there, or switch the chat to a ready harness. (harness not ready: claude)',
    )
    expect(project(NODE)._sessions['draft-1'].hostSessionOwned).toBe(false)
  })

  it('passes any other create failure through unchanged', async () => {
    seed(LOCAL, 'draft-1')
    createSession.mockRejectedValueOnce(new Error('lease denied'))

    await expect(ensure(LOCAL).done).rejects.toThrow(/^lease denied$/)
  })
})

describe('sessionTurnRequest', () => {
  const turn = { text: 'hello', clientMessageId: 'u1' }
  it.each(['claude', 'codex', 'acp-grok', 'opencode'] as const)('sends %s queue priority without requiring steer support', provider => {
    seed(NODE, 'queued', { sessionProvider: provider })
    expect(sessionTurnRequest(useChatStore.getState(), NODE, 'queued', { ...turn, queued: true })).toMatchObject({ priority: 'next' })
  })

  function codexSession(path: string) {
    seed(path, 'codex-sid', {
      sessionProvider: 'codex',
      selectedCodexPermissionPreset: 'auto-review',
      selectedCodexServiceTier: 'fast',
      _providerSessionId: 'thread-1',
    })
  }

  it("carries this desktop's own choices to its host", () => {
    codexSession(LOCAL)

    const request = sessionTurnRequest(useChatStore.getState(), LOCAL, 'codex-sid', {
      ...turn,
      queued: true,
      inputRequest: { requestId: 'form-1', values: { note: 'x' } },
    })

    expect(request).toMatchObject({
      sessionId: 'codex-sid',
      projectPath: LOCAL,
      providerId: 'codex',
      text: 'hello',
      clientMessageId: 'u1',
      turnKind: 'run',
      additionalDirectories: [],
      priority: 'next',
      inputRequest: { requestId: 'form-1', values: { note: 'x' } },
      permissionPreset: 'auto-review',
      serviceTier: 'fast',
      threadId: 'thread-1',
    })
  })

  it('sends the Codex permission preset to a node and keeps the desktop-only choices local', () => {
    codexSession(NODE)

    const request = sessionTurnRequest(useChatStore.getState(), NODE, 'codex-sid', {
      ...turn,
      queued: true,
      inputRequest: { requestId: 'form-1', values: {} },
    })

    expect(request).toMatchObject({ sessionId: 'codex-sid', projectPath: NODE, providerId: 'codex', turnKind: 'run', additionalDirectories: [], permissionPreset: 'auto-review' })
    expect(request.priority).toBe('next')
    for (const key of ['inputRequest', 'serviceTier', 'threadId', 'agent', 'modelParams']) {
      expect(request).not.toHaveProperty(key)
    }
  })

  it('names the OpenCode agent on desktop and node turns while keeping Cursor parameters local', () => {
    seed(LOCAL, 'oc', { sessionProvider: 'opencode', openCodeAgentId: 'general' })
    expect(sessionTurnRequest(useChatStore.getState(), LOCAL, 'oc', turn)).toMatchObject({ agent: 'general' })
    seed(NODE, 'oc', { sessionProvider: 'opencode', openCodeAgentId: 'general' })
    expect(sessionTurnRequest(useChatStore.getState(), NODE, 'oc', turn)).toMatchObject({ agent: 'general' })

    seed(LOCAL, 'cur', { sessionProvider: 'cursor', cursorModelParams: { thinking: 'on' } })
    expect(sessionTurnRequest(useChatStore.getState(), LOCAL, 'cur', turn)).toMatchObject({ modelParams: { thinking: 'on' } })
  })

  it('sends permission and sandbox only with the first turn', () => {
    seed(LOCAL, 'sid', { sessionProvider: 'claude', permissionMode: 'acceptEdits', sandboxInfo: { enabled: true, autoAllowBash: false } })

    const first = sessionTurnRequest(useChatStore.getState(), LOCAL, 'sid', { ...turn, firstTurn: true })
    expect(first).toMatchObject({ permissionMode: 'acceptEdits', sandboxMode: 'on' })

    const later = sessionTurnRequest(useChatStore.getState(), LOCAL, 'sid', turn)
    expect(later).not.toHaveProperty('permissionMode')
    expect(later).not.toHaveProperty('sandboxMode')
  })

  it("falls back to the project's sandbox, and leaves an unknown sandbox to the host", () => {
    seed(LOCAL, 'sid', { sessionProvider: 'claude' }, { sandboxInfo: { enabled: true, autoAllowBash: true } })
    expect(sessionTurnRequest(useChatStore.getState(), LOCAL, 'sid', { ...turn, firstTurn: true })).toMatchObject({ sandboxMode: 'auto' })

    seed(LOCAL, 'sid', { sessionProvider: 'claude', sandboxInfo: null }, { sandboxInfo: null })
    const request = sessionTurnRequest(useChatStore.getState(), LOCAL, 'sid', { ...turn, firstTurn: true })
    expect(request).toMatchObject({ permissionMode: 'default' })
    expect(request).not.toHaveProperty('sandboxMode')
  })

  it("sends the session's model, provider account and folders to a node every turn", () => {
    seed(NODE, 'sid', { sessionProvider: 'claude', selectedModel: 'opus', selectedEffort: 'max', apiProviderId: 'acct', additionalDirs: ['/a', '/a', '/b'] })
    expect(sessionTurnRequest(useChatStore.getState(), NODE, 'sid', turn)).toMatchObject({
      model: 'opus', effort: 'max', apiProviderId: 'acct', ultracode: false, additionalDirectories: ['/a', '/b'],
    })
  })
})

describe('composer preparation for voice and scheduling', () => {
  it('creates the backing voice session in the selected existing worktree without sending the draft', async () => {
    seed(LOCAL, 'voice', { preferredProvider: 'codex', _worktreePath: '/proj/.wt/voice', draftText: 'keep my draft' })
    await expect(prepareComposerSession(LOCAL, { projectPath: LOCAL, sessionId: 'voice' })).resolves.toBe('voice')
    expect(createSession).toHaveBeenCalledWith('local', expect.objectContaining({ cwd: '/proj/.wt/voice', harnessId: 'codex' }))
    expect(activateSession).toHaveBeenCalledWith(LOCAL, 'voice', '/proj/.wt/voice')
    expect(project(LOCAL)._sessions.voice.draftText).toBe('keep my draft')
  })

  it('creates a pending worktree before creating the backing voice session', async () => {
    seed(LOCAL, 'voice', { preferredProvider: 'codex' })
    worktreeState.pendingBaseBranch = 'main'
    const activateWorktree = vi.fn(async () => ({ ok: true, path: '/proj/.wt/new-voice' }))
    Object.assign(window.app, { activateWorktree })
    await prepareComposerSession(LOCAL, { projectPath: LOCAL, sessionId: 'voice' })
    expect(activateWorktree).toHaveBeenCalledWith(LOCAL, expect.objectContaining({ baseBranch: 'main', mode: 'branch', branchName: 'voice' }))
    expect(createSession).toHaveBeenCalledWith('local', expect.objectContaining({ cwd: '/proj/.wt/new-voice' }))
  })

  it('does not activate a stale project mirror when the session chose the project root', async () => {
    seed(LOCAL, 'voice', { preferredProvider: 'codex', environmentSelection: selectionForNewSession('local') })
    worktreeState.pendingBaseBranch = 'main'
    const activateWorktree = vi.fn(async () => ({ ok: true, path: '/proj/.wt/leak' }))
    Object.assign(window.app, { activateWorktree })
    await prepareComposerSession(LOCAL, { projectPath: LOCAL, sessionId: 'voice' })
    expect(activateWorktree).not.toHaveBeenCalled()
  })

  it('follows the project mirror when remote nodes are off, even if the session chose the root', async () => {
    remoteNodes.enabled = false
    try {
      seed(LOCAL, 'voice', { preferredProvider: 'codex', environmentSelection: selectionForNewSession('local') })
      worktreeState.pendingBaseBranch = 'main'
      const activateWorktree = vi.fn(async () => ({ ok: true, path: '/proj/.wt/from-mirror' }))
      Object.assign(window.app, { activateWorktree })
      await prepareComposerSession(LOCAL, { projectPath: LOCAL, sessionId: 'voice' })
      expect(activateWorktree).toHaveBeenCalledWith(LOCAL, expect.objectContaining({ baseBranch: 'main', branchName: 'voice' }))
    } finally {
      remoteNodes.enabled = true
    }
  })

  it('activates the session pending create instead of the project mirror', async () => {
    seed(LOCAL, 'voice', {
      preferredProvider: 'codex',
      environmentSelection: {
        environmentId: 'local',
        selection: { kind: 'create', baseBranch: 'develop', mode: 'branch', branchName: 'from-session', carryLocalChanges: false },
      },
    })
    worktreeState.pendingBaseBranch = 'main'
    worktreeState.pendingBranchName = 'from-mirror'
    const activateWorktree = vi.fn(async () => ({ ok: true, path: '/proj/.wt/session' }))
    Object.assign(window.app, { activateWorktree })
    await prepareComposerSession(LOCAL, { projectPath: LOCAL, sessionId: 'voice' })
    expect(activateWorktree).toHaveBeenCalledWith(LOCAL, expect.objectContaining({
      baseBranch: 'develop', branchName: 'from-session',
    }))
  })

  it('does not fall back to the project root after worktree activation fails', async () => {
    seed(LOCAL, 'voice', { preferredProvider: 'codex' })
    worktreeState.pendingBaseBranch = 'main'
    Object.assign(window.app, { activateWorktree: vi.fn(async () => ({ ok: false, error: 'Checkout failed' })) })
    await expect(prepareComposerSession(LOCAL, { projectPath: LOCAL, sessionId: 'voice' })).resolves.toBeNull()
    expect(createSession).not.toHaveBeenCalled()
  })
})

it('aborts composer preparation if the prewarmed session cannot adopt the selected directory', async () => {
  seed(LOCAL, 'voice', { preferredProvider: 'codex', _worktreePath: '/proj/.wt/voice' })
  getSession.mockResolvedValue({ harnessId: 'codex' })
  activateSession.mockRejectedValue(new Error('Cannot switch worktree'))
  await expect(prepareComposerSession(LOCAL, { projectPath: LOCAL, sessionId: 'voice' })).rejects.toThrow('Cannot switch worktree')
  expect(createSession).not.toHaveBeenCalled()
})

it('applies the selected directory to a prewarmed Codex session before voice starts', async () => {
  seed(LOCAL, 'voice', { preferredProvider: 'codex', _worktreePath: '/proj/.wt/voice' })
  getSession.mockResolvedValue({ harnessId: 'codex' })
  await expect(prepareComposerSession(LOCAL, { projectPath: LOCAL, sessionId: 'voice' })).resolves.toBe('voice')
  expect(createSession).not.toHaveBeenCalled()
  expect(activateSession).toHaveBeenCalledWith(LOCAL, 'voice', '/proj/.wt/voice')
})

it('sends acp-antigravity thought_level from selectedAcpModeId as turn effort', () => {
  seed(LOCAL, 'agy-1', {
    preferredProvider: 'acp-antigravity',
    sessionProvider: 'acp-antigravity',
    acpAgentId: 'antigravity',
    selectedModel: 'gemini-4-carbon',
    selectedEffort: undefined,
    acpModeConfigId: 'thought_level',
    selectedAcpModeId: 'high',
    acpModes: [
      { id: 'low', name: 'Low', description: '' },
      { id: 'medium', name: 'Medium', description: '' },
      { id: 'high', name: 'High', description: '' },
    ],
  })
  const request = sessionTurnRequest(useChatStore.getState(), LOCAL, 'agy-1', {
    text: 'hello',
    clientMessageId: 'u-agy-1',
    firstTurn: true,
  })
  expect(request.model).toBe('gemini-4-carbon')
  expect(request.effort).toBe('high')
})

describe('node defaults for remote drafts', () => {
  const model = (id: string) => ({ id, name: id, description: '' })
  const nodeSettings = (claude: { defaultModel?: string; permissionMode?: string; sandboxMode?: string } = {}) => ({
    claude: { defaultModel: '', defaultEffort: '', permissionMode: '', sandboxMode: '', disabledSkills: [], askUserQuestionPreviewFormat: '', ...claude },
    codex: { defaultModel: '', defaultEffort: '', permissionPreset: '' as const },
    experimentalClaudeOpenAiChatEnabled: false,
    defaultLaunchPreapprovalEnabled: false,
    experimentalMeshEnabled: false,
  })

  beforeEach(async () => {
    // This desktop's own defaults: what a remote draft must never pick up.
    getAppSettings.mockResolvedValue({ agentPreference: {
      claude: { defaultModel: 'local-model', defaultEffort: '', defaultPermissionMode: 'acceptEdits', defaultSandboxMode: '' },
      codex: { defaultModel: '', defaultReasoningEffort: '', defaultPermissionPreset: '', defaultFastMode: false },
    } })
    await _loadDefaultSessionPrefs()
  })

  it("creates a remote draft with its node's defaults once they load", async () => {
    getRemoteAgentSettings.mockResolvedValue(nodeSettings({ defaultModel: 'node-model', permissionMode: 'plan' }))
    // Seeded before the node answered, the way a draft opened at startup is.
    seed(NODE, 'draft-1', { preferredProvider: 'claude', selectedModel: 'local-model', permissionMode: 'default' },
      { claudeModels: [model('local-model'), model('node-model')] })
    await ensure(NODE).done
    expect(getRemoteAgentSettings).toHaveBeenCalledWith('env-1')
    expect(createSession).toHaveBeenCalledWith('env-1', expect.objectContaining({
      settings: expect.objectContaining({ model: 'node-model', permissionMode: 'plan' }),
    }))
  })

  it("keeps this desktop's defaults out of a remote draft when its node sets none", async () => {
    getRemoteAgentSettings.mockResolvedValue(nodeSettings())
    seed(NODE, 'draft-1', { preferredProvider: 'claude', selectedModel: 'local-model', permissionMode: 'default' },
      { claudeModels: [model('node-first'), model('local-model')] })
    await ensure(NODE).done
    const settings = createSession.mock.calls[0][1].settings
    expect(settings.model).toBe('node-first')
    expect(settings.permissionMode).not.toBe('acceptEdits')
  })

  it("seeds a new remote draft from nothing local while its node's settings are unreadable", async () => {
    useChatStore.getState().ensureSession(NODE)
    const draft = project(NODE)._sessions[project(NODE)._activeSessionId!]
    expect(draft.permissionMode).not.toBe('acceptEdits')
    await ensure(NODE).done
    expect(createSession.mock.calls[0][1].settings.permissionMode).not.toBe('acceptEdits')
  })

  it("keeps a permission the user picked on a remote draft over the node's default", async () => {
    getRemoteAgentSettings.mockResolvedValue(nodeSettings({ permissionMode: 'bypassPermissions' }))
    seed(NODE, 'draft-1', { preferredProvider: 'claude', permissionMode: 'plan' })
    await ensure(NODE).done
    // A Preferences read, then a save of another field, re-apply the node's settings.
    applyNodeAgentSettings('env-1', nodeSettings({ permissionMode: 'bypassPermissions' }))
    applyNodeAgentSettings('env-1', nodeSettings({ defaultModel: 'node-model', permissionMode: 'bypassPermissions' }))
    expect(createSession.mock.calls[0][1].settings.permissionMode).toBe('plan')
    expect(project(NODE)._sessions[project(NODE)._activeSessionId!].permissionMode).toBe('plan')
  })

  it("moves an untouched remote draft to the node's changed default", () => {
    applyNodeAgentSettings('env-1', nodeSettings({ permissionMode: 'plan' }), null)
    seed(NODE, 'draft-1', { preferredProvider: 'claude', permissionMode: 'plan' })
    applyNodeAgentSettings('env-1', nodeSettings({ permissionMode: 'bypassPermissions' }))
    expect(project(NODE)._sessions['draft-1'].permissionMode).toBe('bypassPermissions')
  })

  it("coerces a remote project's sandbox once its node's probe answers, after a Preferences read", async () => {
    seed(NODE, 'draft-1', { preferredProvider: 'claude' })
    // A Preferences read carries the settings but no probe.
    applyNodeAgentSettings('env-1', nodeSettings({ sandboxMode: 'on' }))
    expect(project(NODE).sandboxInfo.enabled).toBe(true)
    getRemoteAgentSettings.mockResolvedValue(nodeSettings({ sandboxMode: 'on' }))
    probeRemoteSandbox.mockResolvedValue({ capability: { supportLevel: 'unsupported', platform: 'linux', defaultMode: 'off' } })
    await ensure(NODE).done
    expect(probeRemoteSandbox).toHaveBeenCalledWith('env-1')
    expect(project(NODE).sandboxInfo.enabled).toBe(false)
  })

  it("keeps a sandbox the user set on a remote project over its node's default", () => {
    seed(NODE, 'draft-1', { preferredProvider: 'claude' }, { sandboxInfo: { enabled: true, autoAllowBash: true } })
    applyNodeAgentSettings('env-1', nodeSettings({ sandboxMode: 'on' }), { supportLevel: 'always', platform: 'linux', defaultMode: 'on' })
    expect(project(NODE).sandboxInfo).toEqual({ enabled: true, autoAllowBash: true })
  })

  it('keeps each node on its own defaults', () => {
    cacheNodePrefs('env-1', nodeSettings({ permissionMode: 'plan' }))
    cacheNodePrefs('env-2', nodeSettings({ permissionMode: 'bypassPermissions' }))
    expect(sessionDefaultsFor(NODE, 'claude').permissionMode).toBe('plan')
    expect(sessionDefaultsFor('remote:env-2:/work/app', 'claude').permissionMode).toBe('bypassPermissions')
    expect(sessionDefaultsFor(LOCAL, 'claude').permissionMode).toBe('acceptEdits')
  })
})
