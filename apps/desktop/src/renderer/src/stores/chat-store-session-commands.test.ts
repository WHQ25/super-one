/** @vitest-environment jsdom */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { AgentEvent, SlashCommandInfo } from '@superone/shared/agent-types'

const localStorageState = new Map<string, string>()
const mockLocalStorage = {
  getItem: vi.fn((key: string) => localStorageState.get(key) ?? null),
  setItem: vi.fn((key: string, value: string) => { localStorageState.set(key, value) }),
  removeItem: vi.fn((key: string) => { localStorageState.delete(key) }),
  clear: vi.fn(() => { localStorageState.clear() }),
}

vi.mock('./app', () => ({
  useAppStore: {
    getState: () => ({
      getWorktreeState: () => ({}),
      setActiveWorktree: vi.fn(),
      clearWorktree: vi.fn().mockResolvedValue(undefined),
      clearWorktreeMirror: vi.fn(),
      sandboxCapability: { supportLevel: 'always', platform: 'darwin', defaultMode: 'on' },
      sandboxProbe: null,
      probeSandbox: vi.fn(async () => ({ ok: true as const })),
    }),
  },
}))

const mockLoadStoredSession = vi.fn().mockResolvedValue(null)
vi.mock('@/lib/session-client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/session-client')>(),
  loadStoredSession: (...args: Parameters<typeof import('@/lib/session-client').loadStoredSession>) => mockLoadStoredSession(...args),
}))

const mockWindowAgent = {
  parkSession: vi.fn().mockResolvedValue(undefined),
  parkDraftSession: vi.fn().mockResolvedValue(undefined),
  activateSession: vi.fn().mockResolvedValue(undefined),
  broadcastSessionSetting: vi.fn().mockResolvedValue(undefined),
  prewarm: vi.fn().mockResolvedValue(undefined),
}

const mockWindowApp = {
  createSession: vi.fn().mockResolvedValue(undefined),
  saveSessionState: vi.fn().mockResolvedValue(undefined),
  worktreeExists: vi.fn().mockResolvedValue(true),
  codexListModels: vi.fn().mockResolvedValue([]),
  codexListSkills: vi.fn().mockResolvedValue([]),
  codexCollaborationModeChange: vi.fn().mockResolvedValue(undefined),
  getAppSettings: vi.fn().mockResolvedValue({
    analyticsEnabled: true,
    agentPreference: {
      claude: { defaultModel: '', defaultEffort: '', defaultPermissionMode: '', defaultSandboxMode: '' },
      codex: { defaultModel: '', defaultReasoningEffort: '', defaultPermissionPreset: '' },
    },
  }),
  trace: vi.fn(),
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

const { useChatStore, createDefaultPerSessionState, createDefaultProjectState } = await import('./chat')

const PATH = '/proj'
const SID = 'sid-1'
const SKILL: SlashCommandInfo = { name: 'deploy', description: 'Ship it', argumentHint: '', isSkill: true }
const PROJECT_CATALOG: SlashCommandInfo[] = [{ name: 'existing', description: '', argumentHint: '', isSkill: false }]

function seed(provider: 'claude' | 'dsh') {
  useChatStore.setState({
    activeProject: PATH,
    projectSessions: {
      [PATH]: {
        ...createDefaultProjectState(),
        slashCommands: PROJECT_CATALOG,
        _activeSessionId: SID,
        _sessions: {
          [SID]: { ...createDefaultPerSessionState(), sessionProvider: provider, preferredProvider: provider, _historyHydrated: true },
        },
      },
    },
  })
}

function emit(event: Record<string, unknown>) {
  useChatStore.getState().handleAgentEvent({ ...event, sessionId: SID, projectPath: PATH } as unknown as AgentEvent)
}

const project = () => useChatStore.getState().projectSessions[PATH]!

beforeEach(() => {
  localStorageState.clear()
  vi.clearAllMocks()
})

describe('session_commands routing', () => {
  it('keeps a session-scoped catalog on its session and off the project catalog', () => {
    seed('dsh')
    emit({ type: 'session_commands', commands: [SKILL], scope: 'session' })
    expect(project()._sessions[SID]!.sessionSlashCommands).toEqual([SKILL])
    expect(project().slashCommands).toEqual(PROJECT_CATALOG)
  })

  it('still rebuilds the project catalog from an unscoped runtime list', () => {
    seed('claude')
    emit({ type: 'session_commands', commands: [SKILL] })
    expect(project().slashCommands.map((command) => command.name)).toContain('deploy')
    expect(project()._sessions[SID]!.sessionSlashCommands).toBeUndefined()
  })
})
