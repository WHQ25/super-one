import { registerDefaultProfileScenarios } from './default-agent-profile.test-scenarios'
import { ensureAgentProfileApprovalSchema } from './agent-profile-approval-schema'
import { ensureBotsSchema } from '../db/db-bots'
import { collaborationStore, listUnreadCollaborationMessages, onCollaborationMailboxChanged } from './collaboration-mailbox'
import Database from 'better-sqlite3'
import { execFileSync } from 'child_process'
import { createHash } from 'crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SESSION_AGENT_LAUNCHES_FIELD, type AgentEvent, type SessionAgentProfile } from '@superone/shared/agent-types'
import { SESSION_CONTINUATION_TABLE_DDL, ensureCollaborationGrantUniqueness } from '@superone/runtime/collaboration'
import type { Session, SessionCreateOptions, SessionManager } from './types'

const TEST_CWD = process.cwd()

const state = vi.hoisted(() => ({
  preapprovalEnabled: true,
  db: null as Database.Database | null,
  activateWorktree: vi.fn(),
  rollbackWorktree: vi.fn(async () => {}),
  /** path → main checkout; default: identity (cwd is not a worktree). */
  mainWorktreeByPath: new Map<string, string>(),
  resolveMainWorktreeDir: vi.fn(async (folderPath: string) => {
    return state.mainWorktreeByPath.get(folderPath) ?? folderPath
  }),
  getWorktreeInfo: vi.fn(async (_folderPath: string) => null as import('@superone/shared/agent-types').WorktreeInfo | null),
  resourceCache: {
    claude: {
      models: [{ id: 'test-model', name: 'Test Model', supportedEffortLevels: ['low', 'high'] }],
    },
  } as Record<string, unknown>,
  providers: [{
    id: 'claude-base', harnessId: 'claude', name: 'Claude', isBase: true, config: {}, createdAt: 0, updatedAt: 0,
  }],
  /** Harness catalog rows — the gate for which profiles are offered at all. */
  harnessStatuses: {
    claude: { enabled: true, state: 'ready' },
    codex: { enabled: true, state: 'ready' },
    'acp-grok': { enabled: true, state: 'ready' },
    opencode: { enabled: true, state: 'ready' },
    cursor: { enabled: true, state: 'ready' },
    dsh: { enabled: true, state: 'ready' },
  } as Record<string, { enabled: boolean; state: string }>,
  probeHarness: vi.fn((id: string) => {
    const row = state.harnessStatuses[id]
    if (row?.state === 'needs_auth') row.state = 'ready'
  }),
  credentials: [{ id: 'api-1', name: 'Seed-lei', platformId: 'openai', planId: 'api' }],
  platforms: [{
    id: 'openai',
    name: 'OpenAI',
    brand: 'openai',
    plans: [{
      id: 'api',
      name: 'API',
      auth: 'api-key',
      endpoints: [{ id: 'openai', baseUrl: 'https://api.openai.com/v1', protocols: ['openai-chat'] }],
    }],
  }],
  projects: [] as Array<{ path: string; missing?: boolean }>,
  claudeAccounts: [] as Array<Record<string, unknown>>,
  codexAccounts: [] as Array<Record<string, unknown>>,
  antigravityAccounts: [] as Array<Record<string, unknown>>,
  antigravityDefaultProviderId: null as string | null,
  defaultChatProviderId: null as string | null,
  agentPreference: {
    claude: { defaultModel: 'test-model', defaultEffort: 'high' },
    codex: { defaultModel: '', defaultReasoningEffort: '', defaultFastMode: false },
    acp: { selectedAgentId: null as string | null },
  },
  sessionHost: null as unknown,
  requestControllerHostAction: vi.fn(),
}))

vi.mock('../git/git-run', async () => ({ gitRun: (await import('@superone/runtime/git')).gitRun }))
vi.mock('../environment/environment-host', () => ({
  getEnvironmentHost: () => ({
    getLocalGateway: () => ({ getDescriptor: async () => ({ environmentId: 'env-local' }) }),
    localLabel: async () => '',
  }),
}))
vi.mock('../mcp/superone-mcp-server', () => ({ getSessionHost: () => state.sessionHost }))
vi.mock('../node-host/node-host-controller', () => ({
  requestControllerHostAction: state.requestControllerHostAction,
}))

vi.mock('../app-settings-service', () => ({
  readAppSettings: () => ({
    // Credential fixture uses openai-chat; Claude needs the bridge flag to list it.
    experimentalClaudeOpenAiChatEnabled: true,
    defaultLaunchPreapprovalEnabled: state.preapprovalEnabled,
    agentPreference: state.agentPreference,
  }),
}))
vi.mock('../logger', () => ({ default: { warn: vi.fn(), debug: vi.fn(), info: vi.fn() } }))
vi.mock('../db/database', () => ({
  getDb: () => state.db!,
  getCachedHarnessResources: (harnessId: string) => state.resourceCache[harnessId] ?? null,
}))
vi.mock('../providers/credential-store', () => ({
  listCredentials: () => state.credentials,
  getBinding: () => undefined,
  getCredentialDecrypted: (id: string) => state.credentials.find((credential) => credential.id === id),
}))
vi.mock('../claude/claude-account-service', () => ({
  listKnownAccounts: () => state.claudeAccounts,
}))
vi.mock('../codex/codex-account-store', () => ({
  codexAccountStore: () => ({ list: () => state.codexAccounts }),
}))
vi.mock('@superone/acp/antigravity-account-store', () => ({
  antigravityAccountStore: () => ({
    list: () => state.antigravityAccounts,
    defaultProviderId: () => state.antigravityDefaultProviderId,
  }),
}))
vi.mock('../agent/default-chat-provider', () => ({
  defaultChatProviderId: () => state.defaultChatProviderId,
}))
vi.mock('../providers/registry', () => ({
  getPlatforms: () => state.platforms,
}))
vi.mock('./session-provider-repo', () => ({
  listSessionProviders: () => state.providers,
  getSessionProvider: (id: string) => state.providers.find((row) => row.id === id) ?? null,
}))
vi.mock('../harness/service', () => ({
  getHarnessInstallation: (id: string) => ({
    id,
    ...(state.harnessStatuses[id] ?? { enabled: false, state: 'disabled' }),
  }),
  getHarnessManager: () => ({
    isSessionHarnessRunnable: (id: string) => {
      const row = state.harnessStatuses[id]
      return Boolean(row?.enabled && row.state === 'ready')
    },
  }),
  probeDesktopHarness: state.probeHarness,
}))
vi.mock('../git/worktree-ops', () => ({
  activateWorktree: state.activateWorktree,
  rollbackUnusedDesktopWorktree: state.rollbackWorktree,
  resolveMainWorktreeDir: (folderPath: string) => state.resolveMainWorktreeDir(folderPath),
  getWorktreeInfo: (folderPath: string) => state.getWorktreeInfo(folderPath),
}))
function ensureProjectId(projectPath: string): string {
  const existing = state.db!.prepare('SELECT id FROM projects WHERE path = ?').get(projectPath) as
    | { id: string }
    | undefined
  if (existing) return existing.id
  const id = `proj-${createHash('sha1').update(projectPath).digest('base64url').slice(0, 24)}`
  state.db!.prepare('INSERT INTO projects (id, path) VALUES (?, ?)').run(id, projectPath)
  return id
}

function insertSessionRow(
  id: string,
  projectPath: string,
  title: string | null,
  extras: {
    providerId?: string | null
    isWorktree?: boolean
    worktreePath?: string | null
  } = {},
): void {
  const projectId = ensureProjectId(projectPath)
  state.db!.prepare(`
    INSERT INTO sessions (id, project_id, title, provider_id, is_worktree, worktree_path)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    id,
    projectId,
    title,
    extras.providerId ?? null,
    extras.isWorktree ? 1 : 0,
    extras.worktreePath ?? null,
  )
}

vi.mock('../db/db-sessions', () => ({
  createSession: (
    projectPath: string,
    sessionId: string,
    title?: string,
    isWorktree?: boolean,
    _gitBranch?: string,
    worktreePath?: string,
    providerId?: string,
  ) => {
    // Mirrors the real guard: a session can only be filed under a known project.
    if (!state.projects.some((project) => project.path === projectPath)) {
      throw new Error(`Project not found for path: ${projectPath}`)
    }
    insertSessionRow(sessionId, projectPath, title ?? null, {
      providerId,
      isWorktree,
      worktreePath: worktreePath ?? null,
    })
    return sessionId
  },
  hideSession: (sessionId: string, hidden: boolean) => {
    state.db!.prepare('UPDATE sessions SET is_hidden = ? WHERE id = ?').run(hidden ? 1 : 0, sessionId)
  },
  projectPathOfSession: (sessionId: string) => (state.db!.prepare(
    'SELECT p.path AS path FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ?',
  ).get(sessionId) as { path: string } | undefined)?.path ?? null,
}))
vi.mock('../recent-folders', () => ({
  getRecentFolders: () => state.projects,
  // Mirrors the real upsert, so a registered folder immediately satisfies the
  // "project must exist" guard in createSession above.
  addRecentFolder: (path: string) => {
    if (!state.projects.some((project) => project.path === path)) state.projects.push({ path })
  },
}))

import { fakeHost, fakeSession } from './collaboration-test-fixtures'
import { collaborationWakeQueue, stopCollaborationWakes } from './collaboration-wakes'
import { listAgentMentionTargets, listRunnableSessionAgentProfiles } from './agent-profiles'
import { setRemoteCollaborationPort, type RemoteCollaborationPort } from './collaboration-remote'
import {
  listCollaborationAgents,
  requestSessionAgents,
  runRemoteChildMailboxTool,
  listSessionAgentProfiles,
  getSessionCollaborationRunConfig,
  getSessionCollaborationSystemPrompt,
  sendSessionMessage,
  startSessionAgent,
  retrieveSessionMessages,
  detachSessionChild,
} from './session-collaboration'
import { resolveSessionAgentsConfirm } from './session-collaboration-confirm'
import {
  _resetMainThreadSessionGuardForTests,
  noteLiveAcpSubagent,
  noteParentMainThreadCall,
  PARENT_CALL_WAIT_MS,
} from '../mcp/main-thread-session-guard'

function resultJson(result: { content: Array<{ text: string }> }) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tool replies are free-form JSON that assertions read field by field
  return JSON.parse(result.content[0].text) as Record<string, any>
}

type ApprovedTestLaunch = { launchId: string; summary: string }

/** session_collab_start for an approved launch; the approved summary doubles as the brief. */
function startLaunch(launch: ApprovedTestLaunch, host: SessionManager, task = launch.summary) {
  return startSessionAgent('parent', { launchId: launch.launchId, task }, host)
}

function createSchema(db: Database.Database): void {
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      path TEXT NOT NULL UNIQUE
    );
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id),
      title TEXT,
      provider_id TEXT,
      provider TEXT,
      acp_agent_id TEXT,
      api_provider_id TEXT,
      selected_model TEXT,
      selected_effort TEXT,
      is_worktree INTEGER DEFAULT 0,
      worktree_path TEXT,
      is_hidden INTEGER DEFAULT 0,
      remote_controller_json TEXT
    );
    CREATE TABLE session_collaboration_grants (
      credential_hash TEXT PRIMARY KEY,
      credential_secret TEXT,
      credential_hint TEXT NOT NULL,
      parent_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      child_session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL,
      task TEXT NOT NULL,
      config_json TEXT NOT NULL,
      task_sent INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      started_at TEXT,
      kind TEXT NOT NULL DEFAULT 'spawn'
    );
    CREATE TABLE session_collaboration_messages (
      id TEXT PRIMARY KEY,
      credential_hash TEXT NOT NULL REFERENCES session_collaboration_grants(credential_hash) ON DELETE CASCADE,
      sequence INTEGER NOT NULL,
      sender_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      recipient_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      client_message_id TEXT,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL,
      delivered_at TEXT,
      UNIQUE(credential_hash, sequence),
      UNIQUE(credential_hash, sender_session_id, client_message_id)
    );
    CREATE TABLE session_collaboration_cursors (
      credential_hash TEXT NOT NULL REFERENCES session_collaboration_grants(credential_hash) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      last_sequence INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(credential_hash, session_id)
    );
  `)
  db.exec(SESSION_CONTINUATION_TABLE_DDL)
  ensureCollaborationGrantUniqueness(db)
}

async function approveLaunches(
  parent: Session,
  host: SessionManager,
  count = 1,
  configPatch: Record<string, unknown> = {},
) {
  const emitMock = parent.emitHostEvent as ReturnType<typeof vi.fn>
  const beforeCalls = emitMock.mock.calls.length
  let settled = false
  const promise = requestSessionAgents(parent.id, {
    launches: Array.from({ length: count }, (_, index) => ({
      launchId: `launch-${index}`,
      agentId: 'claude-base',
      summary: `Task ${index}`,
      name: `Agent ${index}`,
      role: 'Worker',
      config: { cwd: TEST_CWD, model: 'test-model', effort: 'high', ...configPatch },
    })),
  }, host).finally(() => { settled = true })
  while (!settled && emitMock.mock.calls.length === beforeCalls) {
    await Promise.resolve()
  }
  const event = emitMock.mock.calls.length > beforeCalls
    ? emitMock.mock.calls.at(-1)?.[0] as AgentEvent | undefined
    : undefined
  if (event?.type === 'permission_request') resolveSessionAgentsConfirm(event.request.requestId, 'accept', {
    [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify(event.request.sessionAgentsConfirm!.launches),
  })
  return resultJson(await promise).launches as Array<ApprovedTestLaunch & { agentId: string }>
}

beforeEach(() => {
  state.preapprovalEnabled = true
  if (state.db) stopCollaborationWakes()
  state.db?.close()
  state.db = new Database(':memory:')
  createSchema(state.db)
  ensureAgentProfileApprovalSchema(state.db)
  // Bot columns the collaboration paths read (parent_bot_id, sessions.bot_id); same DDL as the migration.
  ensureBotsSchema(state.db)
  insertSessionRow('parent', TEST_CWD, 'Parent', { providerId: 'claude-base' })
  state.activateWorktree.mockReset()
  state.rollbackWorktree.mockClear()
  state.mainWorktreeByPath.clear()
  state.resolveMainWorktreeDir.mockClear()
  state.getWorktreeInfo.mockReset()
  state.getWorktreeInfo.mockResolvedValue(null)
  state.probeHarness.mockClear()
  for (const id of ['claude', 'codex', 'acp-grok', 'opencode', 'cursor', 'dsh']) {
    state.harnessStatuses[id] = { enabled: true, state: 'ready' }
  }
  delete state.harnessStatuses['acp-antigravity']
  state.resourceCache = {
    claude: {
      models: [
        { id: 'test-model', name: 'Test Model', supportedEffortLevels: ['low', 'high'] },
        { id: 'alternate-model', name: 'Alternate Model', supportedEffortLevels: ['low', 'high'] },
      ],
    },
  }
  state.providers = [{
    id: 'claude-base', harnessId: 'claude', name: 'Claude', isBase: true, config: {}, createdAt: 0, updatedAt: 0,
  }]
  state.credentials = [{ id: 'api-1', name: 'Seed-lei', platformId: 'openai', planId: 'api' }]
  state.claudeAccounts = []
  state.codexAccounts = []
  state.antigravityAccounts = []
  state.antigravityDefaultProviderId = null
  state.defaultChatProviderId = null
  state.platforms = [{
    id: 'openai',
    name: 'OpenAI',
    brand: 'openai',
    plans: [{
      id: 'api',
      name: 'API',
      auth: 'api-key',
      endpoints: [{ id: 'openai', baseUrl: 'https://api.openai.com/v1', protocols: ['openai-chat'] }],
    }],
  }]
  state.projects = [{ path: TEST_CWD }]
  state.agentPreference = {
    claude: { defaultModel: 'test-model', defaultEffort: 'high' },
    codex: { defaultModel: '', defaultReasoningEffort: '', defaultFastMode: false },
    acp: { selectedAgentId: null },
  }
})

describe('session collaboration', () => {
  it('offers a harness the user just enabled but has never opened a session with', () => {
    state.db!.prepare('UPDATE sessions SET provider_id = NULL').run()
    expect(listSessionAgentProfiles()).toHaveLength(1)
  })

  it('offers a harness whose model catalog has not been fetched yet', () => {
    state.resourceCache = {}
    expect(listSessionAgentProfiles()).toEqual([
      expect.objectContaining({ id: 'claude-base', models: [], defaultConfig: { model: 'test-model', effort: 'high', permissionMode: 'default' } }),
    ])
  })

  it('omits a harness that is disabled or not installed', () => {
    state.harnessStatuses.claude = { enabled: false, state: 'disabled' }
    expect(listSessionAgentProfiles()).toEqual([])
    state.harnessStatuses.claude = { enabled: true, state: 'missing' }
    expect(listSessionAgentProfiles()).toEqual([])
  })

  it('re-probes a stale needs_auth row instead of hiding a harness the user just signed into', () => {
    state.harnessStatuses.claude = { enabled: true, state: 'needs_auth' }
    expect(listSessionAgentProfiles()).toHaveLength(1)
    expect(state.probeHarness).toHaveBeenCalledWith('claude')
  })

  it('offers a suggested task only a harness this host can launch, without probing', () => {
    state.providers = [
      state.providers[0]!,
      { id: 'codex-base', harnessId: 'codex', name: 'Codex', isBase: true, config: {}, createdAt: 0, updatedAt: 0 },
    ]
    state.harnessStatuses.claude = { enabled: true, state: 'needs_auth' }
    state.harnessStatuses.codex = { enabled: true, state: 'ready' }
    expect(listRunnableSessionAgentProfiles().map((profile) => profile.id)).toEqual(['codex-base'])
    expect(state.probeHarness).not.toHaveBeenCalled()
  })
})

describe('@agent mention targets', () => {
  it('gives a base provider the brand keyword rather than its "(Base)" row name', () => {
    state.providers = [{
      id: 'codex-base', harnessId: 'codex', name: 'Codex (Base)', isBase: true, config: {}, createdAt: 0, updatedAt: 0,
    }]
    expect(listAgentMentionTargets()).toEqual([
      expect.objectContaining({
        ref: 'codex-base',
        providerId: 'codex-base',
        slug: 'codex',
        displayName: 'Codex',
        brandKey: 'codex',
        isBase: true,
      }),
    ])
  })

  it('names a base profile after its harness, not its "(Base)" row name', () => {
    state.providers = [
      { id: 'codex-base', harnessId: 'codex', name: 'Codex (Base)', isBase: true, config: {}, createdAt: 0, updatedAt: 0 },
      { id: 'codex-9b2c', harnessId: 'codex', name: 'High Effort Codex', isBase: false, config: {}, createdAt: 1, updatedAt: 1 },
    ]
    expect(listSessionAgentProfiles().map((profile) => profile.name)).toEqual(['Codex', 'High Effort Codex'])
  })

  it('resolves the ACP base provider to the agent behind it', () => {
    state.providers = [{
      id: 'acp-grok', harnessId: 'acp-grok', name: 'Grok (Base)', isBase: true,
      config: { agentId: 'grok-build' }, createdAt: 0, updatedAt: 0,
    }]
    expect(listAgentMentionTargets()).toEqual([
      expect.objectContaining({
        ref: 'acp-grok:grok-build',
        providerId: 'acp-grok',
        acpAgentId: 'grok-build',
        slug: 'grok',
        displayName: 'Grok',
        brandKey: 'acp-grok',
      }),
    ])
  })

  it('never offers an agent that session_collab_request would reject', () => {
    state.harnessStatuses.claude = { enabled: false, state: 'disabled' }
    expect(listAgentMentionTargets()).toEqual([])
    expect(listSessionAgentProfiles()).toEqual([])
  })

  // Forward-looking: user-defined run configurations are just extra provider rows.
  it('names a custom run configuration after itself and keeps the plain keyword on the base row', () => {
    state.providers = [
      { id: 'codex-base', harnessId: 'codex', name: 'Codex (Base)', isBase: true, config: {}, createdAt: 0, updatedAt: 0 },
      { id: 'codex-7f3a', harnessId: 'codex', name: 'Codex', isBase: false, config: {}, createdAt: 1, updatedAt: 1 },
      { id: 'codex-9b2c', harnessId: 'codex', name: 'High Effort Codex', isBase: false, config: {}, createdAt: 2, updatedAt: 2 },
    ]
    expect(listAgentMentionTargets().map((t) => [t.providerId, t.slug, t.displayName])).toEqual([
      ['codex-base', 'codex', 'Codex'],
      ['codex-7f3a', 'codex-2', 'Codex'],
      ['codex-9b2c', 'high-effort-codex', 'High Effort Codex'],
    ])
  })

  it('labels API providers with the platform name and key entry metadata', () => {
    expect(listSessionAgentProfiles()).toEqual([
      expect.objectContaining({
        id: 'claude-base',
        apiProviders: [{
          id: 'api-1',
          name: 'OpenAI',
          brand: 'openai',
          keyName: 'Seed-lei',
        }],
      }),
    ])
  })

  it('formats Codex model ids into the same display names as the chat selector', () => {
    state.db!.prepare('UPDATE sessions SET provider_id = ?').run('codex-base')
    state.providers = [{
      id: 'codex-base', harnessId: 'codex', name: 'Codex', isBase: true, config: {}, createdAt: 0, updatedAt: 0,
    }]
    state.resourceCache = {
      codex: {
        models: [
          {
            id: 'gpt-5.6-sol',
            name: 'gpt-5.6-sol',
            supportedReasoningEfforts: [{ value: 'medium' }],
            serviceTiers: [{ id: 'priority', name: 'Fast', description: 'Lower latency' }],
          },
          { id: 'custom-model', name: 'My Custom Model', supportedReasoningEfforts: [{ value: 'high' }] },
        ],
      },
    }
    state.agentPreference = {
      ...state.agentPreference,
      codex: { defaultModel: 'gpt-5.6-sol', defaultReasoningEffort: 'medium', defaultFastMode: true },
    }

    expect(listSessionAgentProfiles()).toEqual([
      expect.objectContaining({
        id: 'codex-base',
        defaultConfig: { model: 'gpt-5.6-sol', effort: 'medium', fastMode: true, permissionMode: 'default', codexPermissionPreset: 'default' },
        models: [
          expect.objectContaining({
            id: 'gpt-5.6-sol',
            name: 'GPT5.6 Sol',
            serviceTiers: [{ id: 'priority', name: 'Fast', description: 'Lower latency' }],
          }),
          expect.objectContaining({ id: 'custom-model', name: 'My Custom Model' }),
        ],
      }),
    ])
  })

  it('reads the Cursor catalog for a Cursor profile instead of the OpenCode one', () => {
    state.db!.prepare('UPDATE sessions SET provider_id = ?').run('cursor-base')
    state.providers = [{
      id: 'cursor-base', harnessId: 'cursor', name: 'Cursor', isBase: true, config: {}, createdAt: 0, updatedAt: 0,
    }]
    state.resourceCache = {
      opencode: { models: [{ id: 'anthropic/wrong', name: 'Wrong Harness Model' }] },
      cursor: {
        models: [
          { id: 'composer-1', name: 'Composer 1', supportedEffortLevels: ['low', 'medium'] },
          { id: 'gpt-5', name: 'GPT-5', isDefault: true, supportedEffortLevels: ['medium', 'high'] },
          { id: 'retired', name: 'Retired' },
        ],
        disabledModelIds: ['retired'],
      },
    }

    expect(listSessionAgentProfiles()).toEqual([
      expect.objectContaining({
        id: 'cursor-base',
        models: [
          expect.objectContaining({ id: 'composer-1', name: 'Composer 1' }),
          expect.objectContaining({ id: 'gpt-5', name: 'GPT-5' }),
        ],
        defaultConfig: { model: 'gpt-5', effort: 'medium', permissionMode: 'agent' },
      }),
    ])
  })

  it('reads the dsh catalog for a DeepSeek profile', () => {
    state.db!.prepare('UPDATE sessions SET provider_id = ?').run('dsh-base')
    state.providers = [{
      id: 'dsh-base', harnessId: 'dsh', name: 'DeepSeek', isBase: true, config: {}, createdAt: 0, updatedAt: 0,
    }]
    state.resourceCache = {
      dsh: {
        models: [{ id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', supportedEffortLevels: ['medium', 'high'] }],
      },
    }

    expect(listSessionAgentProfiles()).toEqual([
      expect.objectContaining({
        id: 'dsh-base',
        models: [expect.objectContaining({ id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' })],
        defaultConfig: { model: 'deepseek-v4-pro', effort: 'medium', permissionMode: 'default' },
      }),
    ])
  })

  it('exposes the selected Grok model and effort as profile defaults', () => {
    state.db!.prepare('UPDATE sessions SET provider_id = ?').run('acp-base')
    state.providers = [{
      id: 'acp-base', harnessId: 'acp-grok', name: 'Others (ACP)', isBase: true,
      config: { agentId: 'grok-build' }, createdAt: 0, updatedAt: 0,
    }]
    state.resourceCache = {
      acp: {
        selectedAgentId: 'grok-build',
        agents: [{ id: 'grok-build', name: 'Grok', installed: true, commandPreview: 'grok' }],
        configByAgentId: {
          'grok-build': {
            configOptions: [],
            extraModels: [{ id: 'grok-4.5', name: 'Grok 4.5', description: '' }],
            selectedModelId: 'grok-4.5',
            modelConfigId: null,
            extraModes: [
              { id: 'low', name: 'Low', description: '' },
              { id: 'high', name: 'High', description: '' },
            ],
            selectedModeId: 'high',
            modeConfigId: null,
            updatedAt: new Date().toISOString(),
          },
        },
      },
    }

    expect(listSessionAgentProfiles()).toEqual([
      expect.objectContaining({
        id: 'acp-grok',
        acpAgentId: 'grok-build',
        defaultConfig: { model: 'grok-4.5', effort: 'high', permissionMode: 'default' },
      }),
    ])
  })

  it('inherits current defaults without confirmation and applies them to the initial task', async () => {
    const parent = fakeSession('parent')
    const { host, createSession } = fakeHost(parent)
    const promise = requestSessionAgents(parent.id, {
      launches: [{
        launchId: 'defaulted',
        agentId: 'claude-base',
        summary: 'Use profile defaults',
        name: 'Defaults',
        role: 'Worker',
      }],
    }, host)
    const launches = resultJson(await promise).launches
    expect(parent.emitHostEvent).not.toHaveBeenCalled()
    expect(launches[0].config).toMatchObject({ model: 'test-model', effort: 'high' })

    const grants = resultJson(await promise).launches as Array<ApprovedTestLaunch>
    await startLaunch(grants[0], host)

    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({
      model: 'test-model',
      effort: 'high',
    }))
    const child = createSession.mock.results[0]?.value as Session
    expect(child.send).toHaveBeenCalledWith(expect.objectContaining({
      content: 'Use profile defaults',
      model: 'test-model',
      effort: 'high',
    }))
  })

  it('applies approved Codex Fast Mode to the child session and resume config', async () => {
    state.db!.prepare('UPDATE sessions SET provider_id = ?').run('codex-base')
    state.providers = [{
      id: 'codex-base', harnessId: 'codex', name: 'Codex', isBase: true, config: {}, createdAt: 0, updatedAt: 0,
    }]
    state.resourceCache = {
      codex: {
        models: [{
          id: 'gpt-5.6-sol',
          name: 'gpt-5.6-sol',
          supportedReasoningEfforts: [{ value: 'medium' }],
          serviceTiers: [{ id: 'priority', name: 'Fast', description: 'Lower latency' }],
        }],
      },
    }
    state.agentPreference = {
      ...state.agentPreference,
      codex: { defaultModel: 'gpt-5.6-sol', defaultReasoningEffort: 'medium', defaultFastMode: true },
    }
    const parent = fakeSession('parent')
    const { host, createSession } = fakeHost(parent)
    const promise = requestSessionAgents(parent.id, {
      launches: [{
        launchId: 'fast-codex',
        agentId: 'codex-base',
        summary: 'Run with Fast Mode',
        name: 'FastBot',
        role: 'Worker',
      }],
    }, host)
    const launches = resultJson(await promise).launches
    expect(parent.emitHostEvent).not.toHaveBeenCalled()
    expect(launches[0].config.fastMode).toBe(true)

    const grants = resultJson(await promise).launches as Array<ApprovedTestLaunch>
    const started = resultJson(await startLaunch(grants[0], host))

    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({
      providerId: 'codex-base',
      codexServiceTier: 'priority',
    }))
    expect(getSessionCollaborationRunConfig(started.sessionId as string)).toEqual({
      permissionMode: 'default',
      sandboxMode: 'off',
      codexServiceTier: 'priority',
      codexPermissionPreset: 'default',
    })
    expect(started.config).toMatchObject({ fastMode: true })
  })

  it('keeps an explicit agent model and effort ahead of profile defaults', async () => {
    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)
    const promise = requestSessionAgents(parent.id, {
      launches: [{
        launchId: 'explicit',
        agentId: 'claude-base',
        summary: 'Use explicit settings',
        name: 'Explicit',
        role: 'Worker',
        config: { model: 'alternate-model', effort: 'low' },
      }],
    }, host)
    const event = (parent.emitHostEvent as ReturnType<typeof vi.fn>).mock.calls[0][0] as AgentEvent
    if (event.type !== 'permission_request') throw new Error('Expected permission request')
    const launches = event.request.sessionAgentsConfirm!.launches
    expect(launches[0].config).toMatchObject({ model: 'alternate-model', effort: 'low' })
    resolveSessionAgentsConfirm(event.request.requestId, 'accept', {
      [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify(launches),
    })
    await promise
  })

  it('persists the launched provider, model and effort on the child row before its first message', async () => {
    const parent = fakeSession('parent')
    const { host, createSession } = fakeHost(parent)
    const grants = await approveLaunches(parent, host, 1, { apiProviderId: 'api-1' })

    const started = resultJson(await startLaunch(grants[0], host))

    expect(createSession.mock.calls[0][0]).toMatchObject({ apiProviderId: 'api-1', model: 'test-model' })
    // The renderer restores the child's selector state from this row alone — an
    // empty transcript is never persisted by Session, so it must be complete here.
    expect(state.db!.prepare(
      'SELECT api_provider_id, selected_model, selected_effort FROM sessions WHERE id = ?',
    ).get(started.sessionId)).toEqual({
      api_provider_id: 'api-1',
      selected_model: 'test-model',
      selected_effort: 'high',
    })
  })

  it('rejects an apiProviderId that is not a known credential instead of silently using the default provider', async () => {
    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)

    await expect(requestSessionAgents(parent.id, {
      launches: [{
        launchId: 'bad-provider',
        agentId: 'claude-base',
        summary: 'Run on a third-party provider',
        name: 'Agent',
        role: 'Worker',
        // A plausible agent mistake: the platform id rather than the credential id.
        config: { cwd: TEST_CWD, apiProviderId: 'openai' },
      }],
    }, host)).rejects.toThrow(/Unknown apiProviderId.*available: api-1/s)
    expect(parent.emitHostEvent).not.toHaveBeenCalled()
  })

  it('rejects a tampered apiProviderId injected by the confirm response', async () => {
    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)
    const promise = requestSessionAgents(parent.id, {
      launches: [{
        launchId: 'tampered',
        agentId: 'claude-base',
        summary: 'Task',
        name: 'Agent',
        role: 'Worker',
        config: { cwd: TEST_CWD, effort: 'low' },
      }],
    }, host)
    const event = (parent.emitHostEvent as ReturnType<typeof vi.fn>).mock.calls[0][0] as AgentEvent
    if (event.type !== 'permission_request') throw new Error('Expected permission request')
    const launches = event.request.sessionAgentsConfirm!.launches
    launches[0].config.apiProviderId = 'not-a-credential'
    resolveSessionAgentsConfirm(event.request.requestId, 'accept', {
      [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify(launches),
    })

    await expect(promise).rejects.toThrow(/Unknown apiProviderId/)
  })

  it('offers the user\'s launch defaults and subscription accounts, and launches on them when config is left out', async () => {
    state.agentPreference = {
      ...state.agentPreference,
      claude: { ...state.agentPreference.claude, defaultPermissionMode: 'acceptEdits' },
    }
    state.claudeAccounts = [
      { credentialDir: null, email: 'me@example.com', loggedIn: true },
      { credentialDir: '/accounts/b', email: 'team@example.com', loggedIn: true },
    ]
    state.defaultChatProviderId = 'claude-account:/accounts/b'
    const [profile] = listSessionAgentProfiles()
    expect(profile.apiProviders.map((provider) => provider.id)).toEqual(['claude-account:cli', 'claude-account:/accounts/b', 'api-1'])
    expect(profile.apiProviders[1]).toMatchObject({ name: 'Claude', keyName: 'team@example.com' })
    expect(profile.defaultConfig).toEqual({
      model: 'test-model', effort: 'high', permissionMode: 'acceptEdits', apiProviderId: 'claude-account:/accounts/b',
    })

    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)
    const promise = requestSessionAgents(parent.id, {
      launches: [{ launchId: 'defaults', agentId: 'claude-base', summary: 'Task', name: 'Agent', role: 'Worker', config: { apiProviderId: 'claude-account:cli' } }],
    }, host)
    const event = (parent.emitHostEvent as ReturnType<typeof vi.fn>).mock.calls[0][0] as AgentEvent
    if (event.type !== 'permission_request') throw new Error('Expected permission request')
    const launches = event.request.sessionAgentsConfirm!.launches
    expect(launches[0].config).toMatchObject({
      model: 'test-model', effort: 'high', permissionMode: 'acceptEdits', sandboxMode: 'off', apiProviderId: 'claude-account:cli',
    })
    resolveSessionAgentsConfirm(event.request.requestId, 'accept', {
      [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify(launches),
    })
    await expect(promise).resolves.toBeDefined()
  })

  it('offers Antigravity accounts and launches on the default one when config is left out', async () => {
    state.harnessStatuses['acp-antigravity'] = { enabled: true, state: 'ready' }
    state.providers = [{ id: 'acp-antigravity', harnessId: 'acp-antigravity', name: 'Antigravity', isBase: true, config: { agentId: 'antigravity' }, createdAt: 0, updatedAt: 0 }]
    const accountB = '0b5f0c1e-8d1a-4c2b-9f3e-2a4b6c8d0e1f'
    const accountC = '1c6a1d2f-9e2b-4d3c-8a4f-3b5c7d9e1f2a'
    state.antigravityAccounts = [
      { id: 'cli', authMethod: 'oauth-personal', signedIn: true, isDefault: false, isCliDefault: true, email: 'a@example.com', hasApiKey: false },
      { id: accountB, label: 'Work', authMethod: 'oauth-personal', signedIn: true, isDefault: true, isCliDefault: false, email: 'b@example.com', hasApiKey: false },
      { id: accountC, authMethod: 'oauth-personal', signedIn: false, isDefault: false, isCliDefault: false, hasApiKey: false },
    ]
    state.antigravityDefaultProviderId = `antigravity-account:${accountB}`
    const [profile] = listSessionAgentProfiles()
    expect(profile.id).toBe('acp-antigravity')
    expect(profile.apiProviders).toEqual([
      { id: 'antigravity-account:cli', name: 'Antigravity', brand: 'acp-antigravity', keyName: 'Local CLI account · a@example.com' },
      { id: `antigravity-account:${accountB}`, name: 'Antigravity', brand: 'acp-antigravity', keyName: 'Work · b@example.com' },
      { id: `antigravity-account:${accountC}`, name: 'Antigravity', brand: 'acp-antigravity', keyName: 'signed out' },
    ])
    expect(profile.defaultConfig.apiProviderId).toBe(`antigravity-account:${accountB}`)

    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)
    const promise = requestSessionAgents(parent.id, {
      launches: [{ launchId: 'agy', agentId: 'acp-antigravity', summary: 'Task', name: 'Agent', role: 'Worker' }],
    }, host)
    const event = (parent.emitHostEvent as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as AgentEvent | undefined
    if (event?.type === 'permission_request') {
      const launches = event.request.sessionAgentsConfirm!.launches
      expect(launches[0].config.apiProviderId).toBe(`antigravity-account:${accountB}`)
      resolveSessionAgentsConfirm(event.request.requestId, 'accept', { [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify(launches) })
    }
    await expect(promise).resolves.toBeDefined()
  })

  it('approves repeated profiles as independent launches and starts each once', async () => {
    const parent = fakeSession('parent')
    const { host, sessions, createSession } = fakeHost(parent)
    const grants = await approveLaunches(parent, host, 2)

    expect(grants.map((grant) => grant.launchId)).toEqual(['launch-0', 'launch-1'])
    expect(grants[0]).not.toHaveProperty('credential')

    const first = resultJson(await startLaunch(grants[0], host))
    // A retry may omit the brief and never replaces the one already delivered.
    const repeated = resultJson(await startSessionAgent('parent', { launchId: 'launch-0' }, host))
    const second = resultJson(await startLaunch(grants[1], host))

    expect(first).toMatchObject({ status: 'started', reused: false })
    expect(repeated).toMatchObject({ status: 'started', sessionId: first.sessionId, reused: true })
    expect(second.sessionId).not.toBe(first.sessionId)
    expect(createSession).toHaveBeenCalledTimes(2)
    // The child learns who its parent is, never a secret.
    expect(createSession.mock.calls[0][0].systemPromptAppend).toContain('SuperOne session parent')
    expect(getSessionCollaborationSystemPrompt(first.sessionId)).toBe(createSession.mock.calls[0][0].systemPromptAppend)
    expect(sessions.get(first.sessionId)?.send).toHaveBeenCalledWith(expect.objectContaining({ content: 'Task 0' }))
    expect(sessions.get(first.sessionId)?.send).toHaveBeenCalledTimes(1)
  })

  it('requires the brief at start for spawn and scopes launchIds to the requesting session', async () => {
    const parent = fakeSession('parent')
    const { host, createSession } = fakeHost(parent)
    const [grant] = await approveLaunches(parent, host)

    const missing = resultJson(await startSessionAgent('parent', { launchId: grant.launchId }, host))
    expect(missing).toMatchObject({ status: 'error' })
    expect(String(missing.message)).toMatch(/requires a non-empty task/)
    const foreign = resultJson(await startSessionAgent('other', { launchId: grant.launchId, task: 'x' }, host))
    expect(String(foreign.message)).toMatch(/No approved launch "launch-0"/)
    expect(createSession).not.toHaveBeenCalled()
  })

  it('returns session_start when the child begins replying without waiting for the full turn', async () => {
    const parent = fakeSession('parent')
    const sessions = new Map<string, Session>([[parent.id, parent]])
    type ControllableChild = Session & {
      emitEvent: (event: AgentEvent) => void
      finishSend: () => void
    }
    const createSession = vi.fn((options: SessionCreateOptions) => {
      const listeners = new Set<(event: AgentEvent) => void>()
      let resolveSend!: () => void
      const sendDone = new Promise<void>((resolve) => { resolveSend = resolve })
      const child = {
        id: options.id!,
        projectPath: TEST_CWD,
        cwd: TEST_CWD,
        snapshot: { id: options.id!, providerId: 'claude-base', harnessId: 'claude', status: 'idle' } as never,
        emitHostEvent: vi.fn(),
        send: vi.fn(() => sendDone),
        setTitle: vi.fn(),
        isStreaming: vi.fn(() => false),
        admitTaskNotification: vi.fn(async () => {}),
        appendTranscriptMessage: vi.fn(),
        on: vi.fn((handler: (event: AgentEvent) => void) => {
          listeners.add(handler)
          return () => { listeners.delete(handler) }
        }),
        emitEvent: (event: AgentEvent) => {
          for (const handler of listeners) handler(event)
        },
        finishSend: () => resolveSend(),
      } as unknown as ControllableChild
      sessions.set(child.id, child)
      return child
    })
    let activeId: string | null = parent.id
    const host = {
      getSession: (id: string) => sessions.get(id) ?? null,
      getActiveSession: () => (activeId ? sessions.get(activeId) ?? null : null),
      setActiveSession: (_projectPath: string, sessionId: string) => {
        if (!sessions.has(sessionId)) throw new Error(`Session not found: ${sessionId}`)
        activeId = sessionId
      },
      createSession: (options: SessionCreateOptions) => {
        const child = createSession(options)
        activeId = child.id
        return child
      },
      disposeSession: vi.fn(async (id: string) => { sessions.delete(id) }),
      resumeSession: vi.fn((id: string) => {
        const existing = sessions.get(id)
        if (existing) return existing
        throw new Error(`Session ${id} not found`)
      }),
    } as unknown as SessionManager

    const [grant] = await approveLaunches(parent, host)
    const startPromise = startLaunch(grant, host)

    await vi.waitFor(() => {
      const child = [...sessions.values()].find((s) => s.id !== 'parent') as ControllableChild | undefined
      expect(child?.send).toHaveBeenCalled()
    })
    const child = [...sessions.values()].find((s) => s.id !== 'parent') as ControllableChild
    child.emitEvent({
      type: 'message_start',
      message: {
        id: 'asst-1',
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: new Date().toISOString(),
        providerId: 'local',
      },
    })

    const started = resultJson(await startPromise)
    expect(started).toMatchObject({ status: 'started', reused: false })
    // Full turn still in flight — session_start must not wait for it.
    expect(child.send).toHaveBeenCalledTimes(1)
    child.finishSend()
    await expect(child.send.mock.results[0].value).resolves.toBeUndefined()
  })

  it('delivers retry-safe bidirectional mailbox messages with endpoint cursors', async () => {
    const parent = fakeSession('parent')
    const { host, sessions } = fakeHost(parent)
    const [grant] = await approveLaunches(parent, host)
    const started = resultJson(await startLaunch(grant, host))
    const childId = started.sessionId as string

    const sent = resultJson(await sendSessionMessage('parent', {
      to: childId,
      content: 'from parent',
      clientMessageId: 'parent-1',
    }, host))
    // The only peer may be addressed implicitly.
    const retried = resultJson(await sendSessionMessage('parent', {
      content: 'from parent',
      clientMessageId: 'parent-1',
    }, host))
    expect(retried).toMatchObject({ messageId: sent.messageId, reused: true, to: { sessionId: childId, relation: 'child' } })
    const wake = sessions.get(childId)?.admitTaskNotification as ReturnType<typeof vi.fn>
    expect(wake).toHaveBeenCalledTimes(1)
    expect(wake.mock.calls[0][0]).toMatch(/^A collaboration mailbox message is ready\. It is from SuperOne session parent/)

    const childInbox = resultJson(await retrieveSessionMessages(childId, {}, host))
    expect(childInbox.messages).toMatchObject([{ content: 'from parent', from: { sessionId: 'parent', relation: 'parent' } }])
    expect(childInbox.peers).toMatchObject([{ sessionId: 'parent', relation: 'parent' }])
    const drained = resultJson(await retrieveSessionMessages(childId, {}, host))
    expect(drained).toMatchObject({ status: 'empty', messages: [] })
    // An empty mailbox must talk the agent out of re-polling, not just report nothing.
    expect(drained.hint).toMatch(/do not sleep|end your turn/i)
    // Peers stay discoverable after the inbox is drained (e.g. after compaction).
    expect(drained.peers).toMatchObject([{ sessionId: 'parent' }])

    await sendSessionMessage(childId, { content: 'from child' }, host)
    const parentInbox = resultJson(await retrieveSessionMessages('parent', {}, host))
    expect(parentInbox.messages).toMatchObject([{ content: 'from child', from: { sessionId: childId, relation: 'child' } }])
    expect(parentInbox.peers).toMatchObject([{ sessionId: childId, relation: 'child', state: 'idle' }])
    // Only child peers carry a state; the parent's own view of its parent does not.
    expect(childInbox.peers[0]).not.toHaveProperty('state')
  })

  it('detaches a spawn child: hands over unread mail and closes the mailbox both ways', async () => {
    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)
    const [grant] = await approveLaunches(parent, host)
    const childId = resultJson(await startLaunch(grant, host)).sessionId as string
    await sendSessionMessage(childId, { content: 'final report' }, host)
    await sendSessionMessage('parent', { to: childId, content: 'please also check X' }, host)
    expect(getSessionCollaborationSystemPrompt(childId)).toContain('parent')

    const detached = resultJson(await detachSessionChild('parent', { sessionId: childId }, host))
    expect(detached).toMatchObject({ status: 'detached', sessionId: childId, messages: [{ content: 'final report' }] })
    expect(resultJson(await detachSessionChild('parent', { sessionId: childId }, host))).toMatchObject({ alreadyDetached: true })

    const fromChild = await sendSessionMessage(childId, { content: 'still there?' }, host)
    expect(fromChild.isError).toBe(true)
    expect(resultJson(fromChild).message).toMatch(/parent session detached from you/)
    const fromParent = await sendSessionMessage('parent', { to: childId, content: 'hi' }, host)
    expect(resultJson(fromParent).message).toMatch(/mode: "link"/)
    expect(resultJson(await retrieveSessionMessages('parent', {}, host))).toMatchObject({ status: 'empty', peers: [] })
    // An independent top-level session now: no parent prompt or launch settings on resume, no unreadable mail.
    expect(getSessionCollaborationSystemPrompt(childId)).toBeUndefined()
    expect(getSessionCollaborationRunConfig(childId)).toBeNull()
    expect(listUnreadCollaborationMessages(childId)).toEqual([])
  })

  it('hands a continued child\'s channel and launch to its successor, still reached by the old id', async () => {
    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)
    const [grant] = await approveLaunches(parent, host)
    const childId = resultJson(await startLaunch(grant, host)).sessionId as string
    await sendSessionMessage('parent', { to: childId, content: 'before' }, host)
    insertSessionRow('child-next', TEST_CWD, 'Next', { providerId: 'claude-base' })
    const { desktopContinuations } = await import('./session-continuation')
    const stored = { live: null, stored: true }

    expect(desktopContinuations.launch(childId)?.systemPromptAppend).toContain('parent')
    desktopContinuations.continue(childId, 'child-next', stored)

    expect(getSessionCollaborationSystemPrompt('child-next')).toContain('parent')
    expect(getSessionCollaborationSystemPrompt(childId)).toBeUndefined()
    await sendSessionMessage('parent', { to: childId, content: 'after' }, host)
    const inbox = resultJson(await retrieveSessionMessages('child-next', {}, host))
    expect(inbox.messages.map((message: { content: string }) => message.content)).toEqual(['before', 'after'])
    expect(() => desktopContinuations.assert(childId, stored)).toThrow(/already continued/)
  })

  it('retrieves messages from multiple child sessions in one call', async () => {
    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)
    const grants = await approveLaunches(parent, host, 2)
    const first = resultJson(await startLaunch(grants[0], host))
    const second = resultJson(await startLaunch(grants[1], host))

    await sendSessionMessage(first.sessionId, { content: 'first' }, host)
    await sendSessionMessage(second.sessionId, { content: 'second' }, host)

    // Two peers: an implicit recipient is ambiguous, and the error names both.
    const ambiguous = resultJson(await sendSessionMessage('parent', { content: 'hi' }, host))
    expect(ambiguous.status).toBe('error')
    expect(ambiguous.message).toContain(first.sessionId)
    expect(ambiguous.message).toContain(second.sessionId)

    const inbox = resultJson(await retrieveSessionMessages('parent', {}, host))
    expect(inbox.messages).toHaveLength(2)
    expect(inbox.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ fromSessionId: first.sessionId, content: 'first' }),
      expect.objectContaining({ fromSessionId: second.sessionId, content: 'second' }),
    ]))
  })

  it('requires non-empty titles before requesting approval', async () => {
    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)
    const base = { agentId: 'claude-base', summary: 'Review the change' }

    await expect(requestSessionAgents(parent.id, {
      launches: [{ ...base, title: '' }],
    }, host)).rejects.toThrow(/non-empty title/)
    await expect(requestSessionAgents(parent.id, {
      launches: [{ ...base, title: '   ' }],
    }, host)).rejects.toThrow(/non-empty title/)
    expect(parent.emitHostEvent).not.toHaveBeenCalled()
  })

  it('dismisses the agent request when the MCP tool call is cancelled', async () => {
    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)
    const controller = new AbortController()
    const promise = requestSessionAgents(parent.id, {
      launches: [{
        launchId: 'cancelled-launch',
        agentId: 'claude-base',
        summary: 'This launch should never be approved',
        name: 'Cancelled',
        role: 'Worker',
        config: { effort: 'low' },
      }],
    }, host, controller.signal)
    const requestEvent = (parent.emitHostEvent as ReturnType<typeof vi.fn>).mock.calls[0][0] as AgentEvent
    if (requestEvent.type !== 'permission_request') throw new Error('Expected permission request')

    controller.abort()

    expect(resultJson(await promise)).toMatchObject({ status: 'cancelled' })
    expect(parent.emitHostEvent).toHaveBeenLastCalledWith({
      type: 'interaction_resolved',
      interactionType: 'permission',
      requestId: requestEvent.request.requestId,
      approved: false,
    })
    expect(resolveSessionAgentsConfirm(requestEvent.request.requestId, 'accept')).toBe(false)
  })

  it('merges only editable confirm fields and ignores tampered agentId/task/cwd', async () => {
    const parent = fakeSession('parent')
    const { host, createSession } = fakeHost(parent)
    const promise = requestSessionAgents(parent.id, {
      launches: [{
        launchId: 'launch-0',
        agentId: 'claude-base',
        summary: 'Original task',
        name: 'Original',
        role: 'Worker',
        config: { cwd: TEST_CWD, model: 'test-model', effort: 'low', permissionMode: 'default', sandboxMode: 'off' },
      }],
    }, host)
    const event = (parent.emitHostEvent as ReturnType<typeof vi.fn>).mock.calls[0][0] as AgentEvent
    if (event.type !== 'permission_request') throw new Error('Expected permission request')
    resolveSessionAgentsConfirm(event.request.requestId, 'accept', {
      [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify([{
        launchId: 'launch-0',
        agentId: 'tampered-agent',
        summary: 'Hijacked task',
        config: {
          cwd: '/tmp/evil',
          model: 'other-model',
          permissionMode: 'bypassPermissions',
          sandboxMode: 'on',
          worktree: { enabled: true, baseBranch: 'main', mode: 'branch' },
        },
      }]),
    })
    const grants = resultJson(await promise).launches as Array<ApprovedTestLaunch>
    const started = resultJson(await startLaunch(grants[0], host))
    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({
      model: 'other-model',
      permissionMode: 'bypassPermissions',
      sandboxMode: 'on',
      providerId: 'claude-base',
      cwd: TEST_CWD,
    }))
    expect(getSessionCollaborationRunConfig(started.sessionId as string)).toEqual({
      permissionMode: 'bypassPermissions',
      sandboxMode: 'on',
    })
    const child = createSession.mock.results[0]?.value as Session
    expect(child.send).toHaveBeenCalledWith(expect.objectContaining({
      content: 'Original task',
      source: 'collaboration',
      collaboration: expect.objectContaining({ kind: 'initial_task' }),
    }))
  })

  it('shows unread mail without consuming it and removes mail retrieved by the agent', async () => {
    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)
    const [grant] = await approveLaunches(parent, host)
    const started = resultJson(await startLaunch(grant, host))
    const childId = started.sessionId as string
    const changed = vi.fn()
    const unsubscribe = onCollaborationMailboxChanged(changed)
    try {
      await sendSessionMessage('parent', { to: childId, content: 'First', clientMessageId: 'first' }, host)
      await sendSessionMessage('parent', { to: childId, content: 'Second' }, host)
      await sendSessionMessage('parent', { to: childId, content: 'First', clientMessageId: 'first' }, host)
      const unread = listUnreadCollaborationMessages(childId)
      expect(unread.map((message) => message.content)).toEqual(['First', 'Second'])
      expect(listUnreadCollaborationMessages(childId)).toEqual(unread)
      expect(listUnreadCollaborationMessages('parent')).toEqual([])
      expect(changed).toHaveBeenCalledTimes(2)
      await retrieveSessionMessages(childId, {}, host)
      expect(listUnreadCollaborationMessages(childId)).toEqual([])
      expect(changed).toHaveBeenLastCalledWith(childId)
      expect(changed).toHaveBeenCalledTimes(3)
    } finally {
      unsubscribe()
    }
  })

  it('rolls back the mailbox write if its durable notification cannot be enqueued', async () => {
    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)
    const [grant] = await approveLaunches(parent, host)
    const childId = resultJson(await startLaunch(grant, host)).sessionId as string
    collaborationWakeQueue(host)
    state.db!.exec(`CREATE TRIGGER reject_wake BEFORE INSERT ON collaboration_wakes
      BEGIN SELECT RAISE(ABORT, 'inbox unavailable'); END;`)
    const result = await sendSessionMessage('parent', { to: childId, content: 'must stay atomic' }, host)
    expect(result.isError).toBe(true)
    expect(listUnreadCollaborationMessages(childId)).toEqual([])
    expect(state.db!.prepare('SELECT notification_id FROM collaboration_wakes').all()).toEqual([])
  })

  it('holds a wake durably while the recipient is streaming without duplicating transcript bubbles', async () => {
    const parent = fakeSession('parent')
    const { host, sessions } = fakeHost(parent)
    const [grant] = await approveLaunches(parent, host)
    const started = resultJson(await startLaunch(grant, host))
    const childId = started.sessionId as string
    const child = sessions.get(childId)!
    ;(child.isStreaming as ReturnType<typeof vi.fn>).mockReturnValue(true)

    await sendSessionMessage('parent', {
      to: childId,
      content: 'wake while busy',
      clientMessageId: 'wake-1',
    }, host)

    expect(child.admitTaskNotification).not.toHaveBeenCalled()
    expect(state.db!.prepare("SELECT state FROM collaboration_wakes WHERE session_id = ?").get(childId)).toMatchObject({ state: 'queued' })
    ;(child.isStreaming as ReturnType<typeof vi.fn>).mockReturnValue(false)
    collaborationWakeQueue(host).start()
    await vi.waitFor(() => expect(child.admitTaskNotification).toHaveBeenCalledTimes(1))
    // Mailbox content is shown via tool UI only — no collab transcript bubbles.
    expect(child.appendTranscriptMessage).not.toHaveBeenCalled()
    expect(parent.appendTranscriptMessage).not.toHaveBeenCalled()
  })

  it('withdraws queued wakes for mail a retrieve already read', async () => {
    const parent = fakeSession('parent')
    const { host, sessions } = fakeHost(parent)
    const [grant] = await approveLaunches(parent, host)
    const childId = resultJson(await startLaunch(grant, host)).sessionId as string
    const child = sessions.get(childId)!
    ;(child.isStreaming as ReturnType<typeof vi.fn>).mockReturnValue(true)
    const wakeState = (messageId: string) => (state.db!.prepare(
      'SELECT state FROM collaboration_wakes WHERE session_id = ? AND notification_id = ?',
    ).get(childId, `collab-message:${messageId}`) as { state: string }).state

    const ids: string[] = []
    for (const content of ['one', 'two', 'three']) {
      ids.push(resultJson(await sendSessionMessage('parent', { to: childId, content }, host)).messageId as string)
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(ids.map(wakeState)).toEqual(['queued', 'queued', 'queued'])
    expect(child.admitTaskNotification).not.toHaveBeenCalled()

    const read = resultJson(await retrieveSessionMessages(childId, {}, host))
    expect(read.messages.map((message: { messageId: string }) => message.messageId)).toEqual(ids)
    expect(ids.map(wakeState)).toEqual(['cancelled', 'cancelled', 'cancelled'])

    ;(child.isStreaming as ReturnType<typeof vi.fn>).mockReturnValue(false)
    const later = resultJson(await sendSessionMessage('parent', { to: childId, content: 'later' }, host)).messageId as string
    await vi.waitFor(() => expect(wakeState(later)).toBe('admitted'))
    expect(child.admitTaskNotification).toHaveBeenCalledTimes(1)
    expect(child.admitTaskNotification).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ clientMessageId: `collab-message:${later}` }),
    )
    expect(ids.map(wakeState)).toEqual(['cancelled', 'cancelled', 'cancelled'])
  })

  it('keeps those wakes until a deferred retrieve acknowledgement commits', async () => {
    const parent = fakeSession('parent')
    const { host, sessions } = fakeHost(parent)
    const [grant] = await approveLaunches(parent, host)
    const childId = resultJson(await startLaunch(grant, host)).sessionId as string
    const child = sessions.get(childId)!
    ;(child.isStreaming as ReturnType<typeof vi.fn>).mockReturnValue(true)
    const wakeState = (messageId: string) => (state.db!.prepare(
      'SELECT state FROM collaboration_wakes WHERE session_id = ? AND notification_id = ?',
    ).get(childId, `collab-message:${messageId}`) as { state: string }).state
    const first = resultJson(await sendSessionMessage('parent', { to: childId, content: 'one' }, host)).messageId as string
    const second = resultJson(await sendSessionMessage('parent', { to: childId, content: 'two' }, host)).messageId as string

    let commit: (() => void) | undefined
    const read = resultJson(await retrieveSessionMessages(childId, {}, host, undefined, (ack) => { commit = ack }))
    expect(read.messages.map((message: { messageId: string }) => message.messageId)).toEqual([first, second])
    expect([first, second].map(wakeState)).toEqual(['queued', 'queued'])
    expect(listUnreadCollaborationMessages(childId).map((message) => message.id)).toEqual([first, second])

    commit!()
    expect([first, second].map(wakeState)).toEqual(['cancelled', 'cancelled'])
    expect(listUnreadCollaborationMessages(childId)).toEqual([])
  })

  function markWorktreeRemoved(sessionId: string): string {
    const worktreePath = join(tmpdir(), `gone-worktree-${sessionId}`)
    state.db!.prepare('UPDATE sessions SET is_worktree = 1, worktree_path = ? WHERE id = ?')
      .run(worktreePath, sessionId)
    return worktreePath
  }

  it('does not wake a spawn child after its worktree directory is removed', async () => {
    const parent = fakeSession('parent')
    const { host, sessions } = fakeHost(parent)
    const [grant] = await approveLaunches(parent, host)
    const started = resultJson(await startLaunch(grant, host))
    const childId = started.sessionId as string
    const child = sessions.get(childId)!
    markWorktreeRemoved(childId)
    ;(child.admitTaskNotification as ReturnType<typeof vi.fn>).mockClear()

    const sent = resultJson(await sendSessionMessage('parent', {
      to: childId,
      content: 'please continue',
      clientMessageId: 'after-wt-gone',
    }, host))

    expect(sent).toMatchObject({ status: 'error' })
    expect(String(sent.message)).toMatch(/worktree directory has been removed/i)
    expect(child.admitTaskNotification).not.toHaveBeenCalled()

    const retrieved = resultJson(await retrieveSessionMessages(childId, {}, host))
    expect(retrieved.status).toBe('empty')
    expect(retrieved.messages).toEqual([])
  })

  it('does not re-deliver the initial task when restarting a child whose worktree is gone', async () => {
    const parent = fakeSession('parent')
    const { host, sessions } = fakeHost(parent)
    const [grant] = await approveLaunches(parent, host)
    const started = resultJson(await startLaunch(grant, host))
    const childId = started.sessionId as string
    const child = sessions.get(childId)!
    markWorktreeRemoved(childId)
    ;(child.send as ReturnType<typeof vi.fn>).mockClear()

    const retry = resultJson(await startLaunch(grant, host))
    expect(retry).toMatchObject({ status: 'error' })
    expect(String(retry.message)).toMatch(/worktree directory has been removed/i)
    expect(child.send).not.toHaveBeenCalled()
  })

  it('does not activate a link peer after its worktree directory is removed', async () => {
    insertSessionRow('peer-wt-gone', TEST_CWD, 'Peer WT', {
      providerId: 'claude-base',
      isWorktree: true,
      worktreePath: join(tmpdir(), 'gone-link-worktree'),
    })
    const parent = fakeSession('parent')
    const peer = fakeSession('peer-wt-gone')
    const { host, sessions } = fakeHost(parent)
    sessions.set(peer.id, peer)

    const promise = requestSessionAgents(parent.id, {
      launches: [{
        mode: 'link',
        sessionId: 'peer-wt-gone',
        summary: 'Please confirm the types.',
      }],
    }, host)
    const event = (parent.emitHostEvent as ReturnType<typeof vi.fn>).mock.calls[0][0] as AgentEvent
    if (event.type !== 'permission_request') throw new Error('Expected permission request')
    const launches = event.request.sessionAgentsConfirm!.launches
    resolveSessionAgentsConfirm(event.request.requestId, 'accept', {
      [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify(launches),
    })
    const approved = resultJson(await promise)
    const grant = (approved.launches as Array<ApprovedTestLaunch>)[0]

    const linked = resultJson(await startLaunch(grant, host))
    expect(linked).toMatchObject({ status: 'error' })
    expect(String(linked.message)).toMatch(/worktree directory has been removed/i)
    expect(peer.admitTaskNotification).not.toHaveBeenCalled()
  })

  it('restores the parent as the project active session after starting a child', async () => {
    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)
    const [grant] = await approveLaunches(parent, host)
    expect(host.getActiveSession(TEST_CWD)?.id).toBe('parent')
    const started = resultJson(await startLaunch(grant, host))
    expect(started.status).toBe('started')
    // Child create temporarily becomes active, then parent is restored.
    expect(host.getActiveSession(TEST_CWD)?.id).toBe('parent')
  })

  it('restores an empty project active state after starting a child', async () => {
    const parent = fakeSession('parent')
    const { host } = fakeHost(parent, { activeSessionId: null })
    const [grant] = await approveLaunches(parent, host)
    expect(host.getActiveSession(TEST_CWD)).toBeNull()

    const started = resultJson(await startLaunch(grant, host))

    expect(started.status).toBe('started')
    expect(host.getActiveSession(TEST_CWD)).toBeNull()
  })

  it('rejects nested collaboration requests from an existing child session', async () => {
    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)
    const [grant] = await approveLaunches(parent, host)
    const started = resultJson(await startLaunch(grant, host))
    const childId = started.sessionId as string
    const nested = resultJson(await requestSessionAgents(childId, {
      launches: [{ agentId: 'claude-base', summary: 'Nested task', name: 'Nested', role: 'Worker' }],
    }, host))
    expect(nested).toMatchObject({ status: 'error' })
    expect(String(nested.message)).toMatch(/nested/i)
  })

  it('titles child sessions directly using the requested title without role concatenation', async () => {
    const parent = fakeSession('parent')
    const { host, createSession } = fakeHost(parent)
    const promise = requestSessionAgents(parent.id, {
      launches: [{
        launchId: 'reviewer',
        agentId: 'claude-base',
        summary: 'Review the diff carefully',
        title: 'Alice - Reviewer',
        config: { cwd: TEST_CWD, model: 'test-model', effort: 'low' },
      }],
    }, host)
    const event = (parent.emitHostEvent as ReturnType<typeof vi.fn>).mock.calls[0][0] as AgentEvent
    if (event.type !== 'permission_request') throw new Error('Expected permission request')
    const launches = event.request.sessionAgentsConfirm!.launches
    resolveSessionAgentsConfirm(event.request.requestId, 'accept', {
      [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify(launches),
    })
    const grants = resultJson(await promise).launches as Array<ApprovedTestLaunch & { title: string }>
    expect(grants[0]).toMatchObject({ title: 'Alice - Reviewer' })
    await startLaunch(grants[0], host)
    const child = createSession.mock.results[0]?.value as Session
    expect(child.setTitle).toHaveBeenCalledWith('Alice - Reviewer', 'agent')
  })

  it('returns a tool error for a non-peer retrieve filter instead of throwing', async () => {
    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)
    const result = resultJson(await retrieveSessionMessages(parent.id, { from: ['stranger'] }, host))
    expect(result).toMatchObject({ status: 'error' })
    expect(String(result.message)).toMatch(/Not your collaboration peers: stranger/)
  })

  it('denies mailbox tools to an ACP subagent sharing the session connection', async () => {
    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)
    const [grant] = await approveLaunches(parent, host)
    const started = resultJson(await startLaunch(grant, host))
    await sendSessionMessage(started.sessionId, { content: 'for the parent only' }, host)
    noteLiveAcpSubagent('parent', 'sub-1', true)
    vi.useFakeTimers()
    try {
      // No parent tool call was announced on the parent ACP stream.
      const sending = sendSessionMessage('parent', { to: started.sessionId, content: 'x' }, host)
      await vi.advanceTimersByTimeAsync(PARENT_CALL_WAIT_MS)
      const sent = await sending
      expect(sent.isError).toBe(true)
      expect(String(resultJson(sent).message ?? resultJson(sent))).toMatch(/main thread/)
      const reading = retrieveSessionMessages('parent', {}, host)
      await vi.advanceTimersByTimeAsync(PARENT_CALL_WAIT_MS)
      const read = await reading
      expect(read.isError).toBe(true)
      expect(String(resultJson(read).message ?? resultJson(read))).toMatch(/main thread/)
    } finally {
      vi.useRealTimers()
      _resetMainThreadSessionGuardForTests()
    }
    // The subagent neither sent as the parent nor drained its inbox.
    const childInbox = resultJson(await retrieveSessionMessages(started.sessionId, {}, host))
    expect(childInbox.status).toBe('empty')
    const parentInbox = resultJson(await retrieveSessionMessages('parent', {}, host))
    expect(parentInbox.messages).toMatchObject([{ content: 'for the parent only' }])
  })

  it('lets the parent use the mailbox while an ACP subagent is live', async () => {
    const parent = fakeSession('parent')
    const { host, sessions } = fakeHost(parent)
    const [grant] = await approveLaunches(parent, host)
    const started = resultJson(await startLaunch(grant, host))
    const childId = started.sessionId as string
    await sendSessionMessage(childId, { content: 'VERDICT: PASS' }, host)
    noteLiveAcpSubagent('parent', 'sub-1', true)
    try {
      noteParentMainThreadCall('parent', 'tc-retrieve', 'mcp__superone__session_collab_retrieve')
      const read = await retrieveSessionMessages('parent', { from: [childId] }, host)
      expect(read.isError).toBeUndefined()
      expect(resultJson(read).messages).toMatchObject([{ content: 'VERDICT: PASS' }])
      const undelivered = state.db!.prepare(
        "SELECT COUNT(*) AS n FROM session_collaboration_messages WHERE recipient_session_id = 'parent' AND delivered_at IS NULL",
      ).get() as { n: number }
      expect(undelivered.n).toBe(0)

      const wake = sessions.get(childId)?.admitTaskNotification as ReturnType<typeof vi.fn>
      wake.mockClear()
      noteParentMainThreadCall('parent', 'tc-send', 'superone__session_collab_send')
      const sent = await sendSessionMessage('parent', { to: childId, content: 'thanks', clientMessageId: 'review-1' }, host)
      expect(sent.isError).toBeUndefined()
      expect(resultJson(sent)).toMatchObject({ status: 'sent', reused: false })
      expect(wake).toHaveBeenCalledTimes(1)
    } finally {
      _resetMainThreadSessionGuardForTests()
    }
    const childInbox = resultJson(await retrieveSessionMessages(childId, {}, host))
    expect(childInbox.messages).toMatchObject([{ content: 'thanks' }])
  })

  it('tells a session with no peers how to get one', async () => {
    const { host } = fakeHost(fakeSession('loner'))
    const result = resultJson(await retrieveSessionMessages('loner', {}, host))
    expect(result).toMatchObject({ status: 'empty', peers: [] })
    expect(String(result.hint)).toMatch(/session_collab_request/)
  })

  it('approves a link launch, activates without system prompt, and exchanges mailbox messages', async () => {
    insertSessionRow('peer-session', TEST_CWD, 'Peer Review', { providerId: 'claude-base' })
    const parent = fakeSession('parent')
    const peer = fakeSession('peer-session')
    const { host, sessions } = fakeHost(parent)
    sessions.set(peer.id, peer)

    const promise = requestSessionAgents(parent.id, {
      launches: [{
        mode: 'link',
        sessionId: 'peer-session',
        summary: 'Please confirm the request body shape.',
      }],
    }, host)
    const event = (parent.emitHostEvent as ReturnType<typeof vi.fn>).mock.calls[0][0] as AgentEvent
    if (event.type !== 'permission_request') throw new Error('Expected permission request')
    const launches = event.request.sessionAgentsConfirm!.launches
    expect(launches[0]).toMatchObject({
      mode: 'link',
      sessionId: 'peer-session',
      peerTitle: 'Peer Review',
    })
    resolveSessionAgentsConfirm(event.request.requestId, 'accept', {
      [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify(launches),
    })
    const approved = resultJson(await promise)
    expect(approved.status).toBe('approved')
    const grant = (approved.launches as Array<ApprovedTestLaunch & { mode: string; sessionId: string }>)[0]
    expect(grant.mode).toBe('link')
    expect(grant.sessionId).toBe('peer-session')

    // Link peers must never receive system-prompt injection.
    expect(getSessionCollaborationSystemPrompt('peer-session')).toBeUndefined()

    const linked = resultJson(await startLaunch(grant, host))
    expect(linked).toMatchObject({ status: 'linked', mode: 'link', sessionId: 'peer-session' })
    expect(peer.admitTaskNotification).toHaveBeenCalled()
    // The wake tells the peer whom to answer.
    const linkWake = (peer.admitTaskNotification as ReturnType<typeof vi.fn>).mock.calls[0][0] as string
    expect(linkWake).toContain('session_collab_send({ to: "parent" })')
    // Opening delivered as mailbox, not system prompt.
    expect(getSessionCollaborationSystemPrompt('peer-session')).toBeUndefined()

    const sent = resultJson(await sendSessionMessage('parent', {
      to: 'peer-session',
      content: 'Here is the proposed type.',
    }, host))
    expect(sent).toMatchObject({ status: 'sent', to: { sessionId: 'peer-session', relation: 'link' } })

    const retrieved = resultJson(await retrieveSessionMessages('peer-session', {}, host))
    expect(retrieved.status).toBe('messages')
    expect(retrieved.peers).toMatchObject([{ sessionId: 'parent', relation: 'link' }])
    const messages = retrieved.messages as Array<{ content: string }>
    expect(messages.some((m) => m.content.includes('request body') || m.content.includes('proposed type'))).toBe(true)
  })

  it('rejects link without sessionId and self-link', async () => {
    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)
    await expect(requestSessionAgents(parent.id, {
      launches: [{ mode: 'link', summary: 'no id' }],
    }, host)).rejects.toThrow(/sessionId/i)

    await expect(requestSessionAgents(parent.id, {
      launches: [{ mode: 'link', sessionId: 'parent', summary: 'self' }],
    }, host)).rejects.toThrow(/itself/i)
  })

  it('requires start before send on link grants', async () => {
    insertSessionRow('peer-2', TEST_CWD, 'Peer 2', { providerId: 'claude-base' })
    const parent = fakeSession('parent')
    const peer = fakeSession('peer-2')
    const { host, sessions } = fakeHost(parent)
    sessions.set(peer.id, peer)

    const promise = requestSessionAgents(parent.id, {
      launches: [{ mode: 'link', sessionId: 'peer-2', summary: 'hi' }],
    }, host)
    const event = (parent.emitHostEvent as ReturnType<typeof vi.fn>).mock.calls[0][0] as AgentEvent
    if (event.type !== 'permission_request') throw new Error('Expected permission request')
    resolveSessionAgentsConfirm(event.request.requestId, 'accept', {
      [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify(event.request.sessionAgentsConfirm!.launches),
    })
    await promise
    const early = resultJson(await sendSessionMessage('parent', {
      to: 'peer-2',
      content: 'too early',
    }, host))
    expect(early).toMatchObject({ status: 'error' })
    expect(String(early.message)).toMatch(/not one of your collaboration peers/i)
  })

  /**
   * Handoff = spawn's launch shape, but the created session is a sibling that owns
   * the task. The three load-bearing differences are asserted here: no collaboration
   * system prompt, no endpoint row (child_session_id stays NULL so every
   * parent→child query skips it), and a provenance line
   * in the delivered task since the receiver has no other way to trace the work.
   */
  async function approveHandoff(parent: Session, host: SessionManager) {
    const promise = requestSessionAgents(parent.id, {
      launches: [{
        mode: 'handoff',
        agentId: 'claude-base',
        summary: 'Finish phase 2 of the migration and run the focused tests.',
        name: 'Dana',
        role: 'Implementer',
        config: { cwd: TEST_CWD, model: 'test-model', effort: 'high', permissionMode: 'bypassPermissions' },
      }],
    }, host)
    const event = (parent.emitHostEvent as ReturnType<typeof vi.fn>).mock.calls[0][0] as AgentEvent
    if (event.type !== 'permission_request') throw new Error('Expected permission request')
    const launches = event.request.sessionAgentsConfirm!.launches
    expect(launches[0]).toMatchObject({ mode: 'handoff', agentId: 'claude-base' })
    resolveSessionAgentsConfirm(event.request.requestId, 'accept', {
      [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify(launches),
    })
    const approved = resultJson(await promise)
    expect(approved.status).toBe('approved')
    return (approved.launches as Array<ApprovedTestLaunch & { mode: string }>)[0]
  }

  it('hands off to a sibling session with the task but no collaboration prompt or mailbox', async () => {
    const parent = fakeSession('parent')
    const { host, sessions, createSession } = fakeHost(parent)
    const grant = await approveHandoff(parent, host)
    expect(grant.mode).toBe('handoff')

    const started = resultJson(await startLaunch(grant, host))
    expect(started).toMatchObject({ status: 'started', mode: 'handoff', reused: false })
    expect(String(started.note)).toMatch(/sibling/i)

    const sessionId = started.sessionId as string
    // No collaboration system prompt — the receiver cannot reply at all.
    expect(createSession.mock.calls[0][0].systemPromptAppend).toBeUndefined()
    expect(getSessionCollaborationSystemPrompt(sessionId)).toBeUndefined()
    // Approved permission mode applies at creation...
    expect(createSession.mock.calls[0][0].permissionMode).toBe('bypassPermissions')
    // ...but is not re-pinned on resume: the sibling is the user's session from here on.
    expect(getSessionCollaborationRunConfig(sessionId)).toBeNull()

    // Never an endpoint: the sidebar/archive parent→child joins must skip this session.
    const row = state.db!.prepare(`
      SELECT kind, child_session_id, started_at FROM session_collaboration_grants
      WHERE parent_session_id = 'parent'
    `).get() as { kind: string; child_session_id: string | null; started_at: string | null }
    expect(row.kind).toBe('handoff')
    expect(row.child_session_id).toBeNull()
    expect(row.started_at).toBeTruthy()

    const child = sessions.get(sessionId)!
    const sent = (child.send as ReturnType<typeof vi.fn>).mock.calls[0][0] as { content: string }
    expect(sent.content).toContain('Handed off from SuperOne session `parent`')
    expect(sent.content).toContain('Finish phase 2 of the migration')
  })

  it('refuses mailbox traffic across a handoff from either side', async () => {
    const parent = fakeSession('parent')
    const { host } = fakeHost(parent)
    const grant = await approveHandoff(parent, host)
    const started = resultJson(await startLaunch(grant, host))
    const sessionId = started.sessionId as string

    const send = resultJson(await sendSessionMessage('parent', {
      to: sessionId,
      content: 'any follow-up?',
    }, host))
    expect(send).toMatchObject({ status: 'error' })
    expect(String(send.message)).toMatch(/one-way/i)

    const reply = resultJson(await sendSessionMessage(sessionId, { to: 'parent', content: 'question?' }, host))
    expect(String(reply.message)).toMatch(/one-way/i)

    // The sibling has no peers at all.
    const retrieve = resultJson(await retrieveSessionMessages(sessionId, {}, host))
    expect(retrieve).toMatchObject({ status: 'empty', peers: [] })
  })

  it('is idempotent on retry: same sibling session, task delivered once', async () => {
    const parent = fakeSession('parent')
    const { host, sessions, createSession } = fakeHost(parent)
    const grant = await approveHandoff(parent, host)
    const first = resultJson(await startLaunch(grant, host))
    const second = resultJson(await startLaunch(grant, host))

    expect(second).toMatchObject({ status: 'started', mode: 'handoff', reused: true })
    expect(second.sessionId).toBe(first.sessionId)
    expect(createSession).toHaveBeenCalledTimes(1)
    const child = sessions.get(first.sessionId as string)!
    expect(child.send).toHaveBeenCalledTimes(1)
  })

  /**
   * A spawn child is FK-linked to its grant (delete cascades the row away, so a retry
   * cannot find the launch at all). A handoff session is not, so this retry path
   * is reachable with a session that no longer exists.
   */
  it('reports a deleted handoff session instead of throwing on retry', async () => {
    const parent = fakeSession('parent')
    const { host, sessions } = fakeHost(parent)
    const grant = await approveHandoff(parent, host)
    const started = resultJson(await startLaunch(grant, host))
    const sessionId = started.sessionId as string

    sessions.delete(sessionId)
    state.db!.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId)

    const retry = resultJson(await startLaunch(grant, host))
    expect(retry).toMatchObject({ status: 'error' })
    expect(String(retry.message)).toMatch(/no longer exists/i)
  })

  it('lets a handoff receiver hand off again — siblings are not nested children', async () => {
    const parent = fakeSession('parent')
    const { host, sessions } = fakeHost(parent)
    const grant = await approveHandoff(parent, host)
    const started = resultJson(await startLaunch(grant, host))
    const sibling = sessions.get(started.sessionId as string)!

    const promise = requestSessionAgents(sibling.id, {
      launches: [{
        mode: 'handoff',
        agentId: 'claude-base',
        summary: 'Run phase 3.',
        name: 'Eli',
        role: 'Implementer',
        config: { cwd: TEST_CWD, effort: 'low' },
      }],
    }, host)
    const event = (sibling.emitHostEvent as ReturnType<typeof vi.fn>).mock.calls
      .map((call) => call[0] as AgentEvent)
      .find((e) => e.type === 'permission_request')
    if (!event || event.type !== 'permission_request') throw new Error('Expected permission request')
    resolveSessionAgentsConfirm(event.request.requestId, 'decline', {})
    expect(resultJson(await promise).status).toBe('rejected')
  })

  // #65: one lead's link used to occupy the peer's only endpoint slot for good.
  it('lets several sessions link a handoff session, each over its own channel', async () => {
    const parent = fakeSession('parent')
    const { host, sessions } = fakeHost(parent)
    const grant = await approveHandoff(parent, host)
    const siblingId = resultJson(await startLaunch(grant, host)).sessionId as string

    for (const leadId of ['lead-a', 'lead-b']) {
      insertSessionRow(leadId, TEST_CWD, leadId, { providerId: 'claude-base' })
      const lead = fakeSession(leadId)
      sessions.set(leadId, lead)
      const promise = requestSessionAgents(leadId, {
        launches: [{ mode: 'link', sessionId: siblingId, summary: 'Release sync' }],
      }, host)
      const event = (lead.emitHostEvent as ReturnType<typeof vi.fn>).mock.calls[0][0] as AgentEvent
      if (event.type !== 'permission_request') throw new Error('Expected permission request')
      resolveSessionAgentsConfirm(event.request.requestId, 'accept', {
        [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify(event.request.sessionAgentsConfirm!.launches),
      })
      const approved = resultJson(await promise)
      expect(approved.status).toBe('approved')
      const launch = (approved.launches as ApprovedTestLaunch[])[0]
      expect(resultJson(await startSessionAgent(leadId, { launchId: launch.launchId }, host)))
        .toMatchObject({ status: 'linked', sessionId: siblingId })
      expect(resultJson(await sendSessionMessage(leadId, { to: siblingId, content: `from ${leadId}` }, host)))
        .toMatchObject({ status: 'sent' })
    }

    const retrieved = resultJson(await retrieveSessionMessages(siblingId, {}, host))
    expect(retrieved.peers).toEqual([
      expect.objectContaining({ sessionId: 'lead-a', relation: 'link' }),
      expect.objectContaining({ sessionId: 'lead-b', relation: 'link' }),
    ])
    expect((retrieved.messages as Array<{ content: string }>).map((message) => message.content))
      .toEqual(['from lead-a', 'from lead-b'])
  })
})

describe('child session project attribution', () => {
  // Real directories, since resolveCwd stats the path. OTHER_PROJECT sits inside
  // TEST_CWD, so it also covers "the more specific project wins".
  // Real directories outside TEST_CWD — resolveCwd stats the path, and anchoring
  // these to the repo layout would break as soon as vitest runs from another cwd.
  let OTHER_PROJECT: string
  let NESTED_IN_OTHER: string
  beforeEach(() => {
    OTHER_PROJECT = mkdtempSync(join(tmpdir(), 'collab-project-'))
    NESTED_IN_OTHER = join(OTHER_PROJECT, 'packages')
    mkdirSync(NESTED_IN_OTHER)
  })
  afterEach(() => {
    rmSync(OTHER_PROJECT, { recursive: true, force: true })
  })

  async function startChild(
    cwd: string,
    host: SessionManager,
    parent: Session,
    configPatch: Record<string, unknown> = {},
  ) {
    const [launch] = await approveLaunches(parent, host, 1, { cwd, ...configPatch })
    return resultJson(await startLaunch(launch, host))
  }

  it('files the child under the project owning its cwd, not the parent project', async () => {
    state.projects = [{ path: TEST_CWD }, { path: OTHER_PROJECT }]
    const parent = fakeSession('parent')
    const { host, createSession } = fakeHost(parent)

    await startChild(OTHER_PROJECT, host, parent)

    expect(createSession.mock.calls[0][0].projectPath).toBe(OTHER_PROJECT)
    const row = state.db!.prepare(`
      SELECT p.path AS project_path
      FROM sessions s JOIN projects p ON p.id = s.project_id
      WHERE s.id != ?
    `).get('parent') as { project_path: string }
    expect(row.project_path).toBe(OTHER_PROJECT)
  })

  it('walks up to the owning project when the cwd is a subdirectory of it', async () => {
    state.projects = [{ path: TEST_CWD }, { path: OTHER_PROJECT }]
    const parent = fakeSession('parent')
    const { host, createSession } = fakeHost(parent)

    await startChild(NESTED_IN_OTHER, host, parent)

    expect(createSession.mock.calls[0][0].projectPath).toBe(OTHER_PROJECT)
    expect(createSession.mock.calls[0][0].cwd).toBe(NESTED_IN_OTHER)
  })

  it('lets the most specific project win when projects are nested', async () => {
    state.projects = [{ path: TEST_CWD }, { path: OTHER_PROJECT }, { path: NESTED_IN_OTHER }]
    const parent = fakeSession('parent')
    const { host, createSession } = fakeHost(parent)

    await startChild(NESTED_IN_OTHER, host, parent)

    expect(createSession.mock.calls[0][0].projectPath).toBe(NESTED_IN_OTHER)
  })

  it('registers a directory no open project owns rather than misfiling it under the parent', async () => {
    state.projects = [{ path: TEST_CWD }]
    const parent = fakeSession('parent')
    const { host, createSession } = fakeHost(parent)

    await startChild(OTHER_PROJECT, host, parent)

    expect(state.projects.map((project) => project.path)).toContain(OTHER_PROJECT)
    expect(createSession.mock.calls[0][0].projectPath).toBe(OTHER_PROJECT)
  })

  it('does not register a directory the parent project already covers', async () => {
    state.projects = [{ path: TEST_CWD }]
    const parent = fakeSession('parent')
    const { host, createSession } = fakeHost(parent)

    await startChild(TEST_CWD, host, parent)

    expect(state.projects).toHaveLength(1)
    expect(createSession.mock.calls[0][0].projectPath).toBe(TEST_CWD)
  })

  it('rolls back an unused worktree if control expires during activation', async () => {
    const worktreePath = join(tmpdir(), 'collab-fenced-worktree')
    let stale = false
    state.activateWorktree.mockImplementation(async () => { stale = true; return { ok: true, path: worktreePath, recordedBranch: 'fenced' } })
    const parent = fakeSession('parent')
    const { host, createSession } = fakeHost(parent)
    const worktree = { enabled: true, baseBranch: 'main', mode: 'branch', branchName: 'fenced' }
    const [launch] = await approveLaunches(parent, host, 1, { cwd: TEST_CWD, worktree })
    await expect(startSessionAgent('parent', { launchId: launch.launchId, task: 'Task' }, host, () => { if (stale) throw new Error('lease stale') })).rejects.toThrow('lease stale')
    expect(state.rollbackWorktree).toHaveBeenCalledWith(TEST_CWD, worktreePath, worktree)
    expect(createSession).not.toHaveBeenCalled()
  })

  it('does not register the worktree path when a launch cuts a worktree', async () => {
    const worktreePath = join(tmpdir(), 'collab-fake-worktree')
    state.projects = [{ path: TEST_CWD }]
    state.activateWorktree.mockResolvedValue({ ok: true, path: worktreePath, recordedBranch: 'feature' })
    const parent = fakeSession('parent')
    const { host, createSession } = fakeHost(parent)

    await startChild(TEST_CWD, host, parent, {
      worktree: { enabled: true, baseBranch: 'main', mode: 'branch', branchName: 'wt' },
    })

    expect(state.projects).toHaveLength(1)
    expect(createSession.mock.calls[0][0].projectPath).toBe(TEST_CWD)
    expect(createSession.mock.calls[0][0].cwd).toBe(worktreePath)
  })

  it('attributes a worktree child by its requested cwd, not the worktree path', async () => {
    const worktreePath = join(tmpdir(), 'collab-fake-worktree')
    state.projects = [{ path: TEST_CWD }, { path: OTHER_PROJECT }]
    state.activateWorktree.mockResolvedValue({ ok: true, path: worktreePath, recordedBranch: 'feature' })
    const parent = fakeSession('parent')
    const { host, createSession } = fakeHost(parent)

    await startChild(OTHER_PROJECT, host, parent, {
      worktree: { enabled: true, baseBranch: 'main', mode: 'branch', branchName: 'wt' },
    })

    // The worktree lives outside every project, but it was cut from OTHER_PROJECT.
    expect(state.activateWorktree).toHaveBeenCalledWith(OTHER_PROJECT, expect.anything())
    expect(createSession.mock.calls[0][0].projectPath).toBe(OTHER_PROJECT)
    expect(createSession.mock.calls[0][0].cwd).toBe(worktreePath)
  })

  it('files a child whose cwd is a git worktree under the main project, not as its own project', async () => {
    // Collab defaults cwd to parent.cwd. When the parent already works in a
    // SuperOne worktree, that path sits outside every project root and used to
    // be registered as a sidebar project (tjdllgg-… style folder names).
    const parentWorktree = mkdtempSync(join(tmpdir(), 'parent-wt-'))
    state.projects = [{ path: TEST_CWD }]
    state.mainWorktreeByPath.set(parentWorktree, TEST_CWD)
    const parent = fakeSession('parent', { cwd: parentWorktree, projectPath: TEST_CWD })
    const { host, createSession } = fakeHost(parent)

    await startChild(parentWorktree, host, parent)

    expect(state.projects).toEqual([{ path: TEST_CWD }])
    expect(createSession.mock.calls[0][0].projectPath).toBe(TEST_CWD)
    expect(createSession.mock.calls[0][0].cwd).toBe(parentWorktree)
    rmSync(parentWorktree, { recursive: true, force: true })
  })

  it('reuses an existing non-main worktree when mode is attach and never rolls it back on failure', async () => {
    const existingWt = mkdtempSync(join(tmpdir(), 'existing-attach-wt-'))
    try {
      state.projects = [{ path: TEST_CWD }]
      state.getWorktreeInfo.mockResolvedValue({
        isWorktree: false,
        currentBranch: 'main',
        entries: [
          { path: TEST_CWD, branch: 'main', head: '111111111111', isMain: true, isCurrent: true },
          { path: existingWt, branch: 'feat/existing', head: '222222222222', isMain: false, isCurrent: false },
        ],
      })
      const parent = fakeSession('parent')
      const { host, createSession } = fakeHost(parent)
      const [launch] = await approveLaunches(parent, host, 1, {
        cwd: TEST_CWD,
        worktree: { enabled: true, baseBranch: 'feat/existing', mode: 'attach' },
      })
      expect(launch.config.cwd).toBe(TEST_CWD)
      expect(launch.config.worktree).toMatchObject({
        enabled: true,
        mode: 'attach',
        baseBranch: 'feat/existing',
        existing: true,
        worktreePath: existingWt,
      })

      await startSessionAgent('parent', { launchId: launch.launchId, task: 'Task' }, host)
      expect(state.activateWorktree).not.toHaveBeenCalled()
      expect(createSession.mock.calls[0][0].projectPath).toBe(TEST_CWD)
      expect(createSession.mock.calls[0][0].cwd).toBe(existingWt)
      expect(createSession.mock.calls[0][0].gitBranch).toBe('feat/existing')

      const row = state.db!.prepare('SELECT is_worktree, worktree_path FROM sessions WHERE id = ?')
        .get(createSession.mock.calls[0][0].id) as { is_worktree: number; worktree_path: string | null }
      expect(row).toEqual({ is_worktree: 1, worktree_path: existingWt })

      // Failure after start must not delete an existing worktree.
      const [failLaunch] = await approveLaunches(parent, host, 1, {
        cwd: TEST_CWD,
        worktree: { enabled: true, baseBranch: 'feat/existing', mode: 'attach' },
      })
      createSession.mockImplementationOnce(() => { throw new Error('boom') })
      await expect(startSessionAgent('parent', { launchId: failLaunch.launchId, task: 'Task' }, host)).rejects.toThrow('boom')
      expect(state.rollbackWorktree).not.toHaveBeenCalled()
    } finally {
      state.getWorktreeInfo.mockReset()
      state.getWorktreeInfo.mockResolvedValue(null)
      rmSync(existingWt, { recursive: true, force: true })
    }
  })

  it('normalizes cwd pointing to an existing worktree so display and db match attach', async () => {
    const existingWt = mkdtempSync(join(tmpdir(), 'existing-cwd-wt-'))
    try {
      state.projects = [{ path: TEST_CWD }]
      state.mainWorktreeByPath.set(existingWt, TEST_CWD)
      state.getWorktreeInfo.mockResolvedValue({
        isWorktree: true,
        currentBranch: 'feat/by-cwd',
        entries: [
          { path: TEST_CWD, branch: 'main', head: '111111111111', isMain: true, isCurrent: false },
          { path: existingWt, branch: 'feat/by-cwd', head: '222222222222', isMain: false, isCurrent: true },
        ],
      })
      const parent = fakeSession('parent')
      const { host, createSession } = fakeHost(parent)
      const [launch] = await approveLaunches(parent, host, 1, { cwd: existingWt })
      expect(launch.config.cwd).toBe(TEST_CWD)
      expect(launch.config.worktree).toMatchObject({
        enabled: true,
        mode: 'attach',
        baseBranch: 'feat/by-cwd',
        existing: true,
        worktreePath: existingWt,
      })

      await startSessionAgent('parent', { launchId: launch.launchId, task: 'Task' }, host)
      expect(createSession.mock.calls[0][0].projectPath).toBe(TEST_CWD)
      expect(createSession.mock.calls[0][0].cwd).toBe(existingWt)
      expect(createSession.mock.calls[0][0].gitBranch).toBe('feat/by-cwd')
    } finally {
      state.getWorktreeInfo.mockReset()
      state.getWorktreeInfo.mockResolvedValue(null)
      rmSync(existingWt, { recursive: true, force: true })
    }
  })

  it('repro: parent is a worktree session of main — default launch cwd is project root, not the worktree leaf', async () => {
    // Exact packaged-app failure (2026-08-07):
    //   parent project_path = …/Projects/super-one
    //   parent.cwd / worktree_path = …/.worktrees/super-one/tjdnup-b375880
    //   collab request omitted cwd → grant stored parent.cwd → fake project "tjdnup-…"
    const { homedir } = await import('os')
    const { realpathSync } = await import('fs')
    const managedRoot = join(homedir(), '.worktrees', 'super-one-repro')
    mkdirSync(managedRoot, { recursive: true })
    const parentWt = mkdtempSync(join(managedRoot, 'tjdnup-'))
    const parentWtCanon = realpathSync(parentWt)
    state.projects = [{ path: TEST_CWD }]
    state.mainWorktreeByPath.set(parentWt, TEST_CWD)
    state.mainWorktreeByPath.set(parentWtCanon, TEST_CWD)
    const parent = fakeSession('parent', { cwd: parentWt, projectPath: TEST_CWD })
    const { host, createSession } = fakeHost(parent)

    // No config.cwd — exercises defaultLaunchCwd (must NOT copy parent.cwd).
    const promise = requestSessionAgents(parent.id, {
      launches: [{
        launchId: 'repro-default-cwd',
        agentId: 'claude-base',
        summary: 'Polish collab copy',
        name: 'CopySmith',
        role: 'Implementer',
        config: { model: 'test-model', effort: 'high' },
      }],
    }, host)
    const grants = resultJson(await promise).launches as Array<ApprovedTestLaunch & { config: { cwd: string } }>
    const proposed = grants[0]!
    expect(proposed.config.cwd).toBe(TEST_CWD)
    expect(proposed.config.cwd).not.toBe(parentWt)
    expect(proposed.config.cwd).not.toBe(parentWtCanon)

    await startLaunch(grants[0]!, host)

    expect(state.projects.map((p) => p.path)).toEqual([TEST_CWD])
    expect(createSession.mock.calls[0][0].projectPath).toBe(TEST_CWD)
    expect(createSession.mock.calls[0][0].cwd).toBe(TEST_CWD)
    const row = state.db!.prepare(`
      SELECT p.path AS project_path, s.is_worktree, s.worktree_path
      FROM sessions s JOIN projects p ON p.id = s.project_id
      WHERE s.id != ?
    `).get('parent') as { project_path: string; is_worktree: number; worktree_path: string | null }
    expect(row.project_path).toBe(TEST_CWD)
    // Runtime cwd is project root (no worktree cut) — not a worktree session.
    expect(row.is_worktree).toBe(0)
    expect(row.worktree_path).toBeNull()
    rmSync(parentWt, { recursive: true, force: true })
  })

  it('repro: even if grant cwd is already the parent worktree path, never register it as a project', async () => {
    // Adversarial / old-client grant: config.cwd already points at the worktree leaf.
    // start must still file under main and record worktree_path.
    const { homedir } = await import('os')
    const { realpathSync } = await import('fs')
    const managedRoot = join(homedir(), '.worktrees', 'super-one-repro2')
    mkdirSync(managedRoot, { recursive: true })
    const parentWt = mkdtempSync(join(managedRoot, 'tjdnup-'))
    const parentWtCanon = realpathSync(parentWt)
    state.projects = [{ path: TEST_CWD }]
    state.mainWorktreeByPath.set(parentWt, TEST_CWD)
    state.mainWorktreeByPath.set(parentWtCanon, TEST_CWD)
    const parent = fakeSession('parent', { cwd: parentWt, projectPath: TEST_CWD })
    const { host, createSession } = fakeHost(parent)

    await startChild(parentWt, host, parent)

    expect(state.projects.map((p) => p.path)).toEqual([TEST_CWD])
    expect(createSession.mock.calls[0][0].projectPath).toBe(TEST_CWD)
    expect(createSession.mock.calls[0][0].cwd).toBe(parentWt)
    const row = state.db!.prepare(`
      SELECT p.path AS project_path, s.is_worktree, s.worktree_path
      FROM sessions s JOIN projects p ON p.id = s.project_id
      WHERE s.id != ?
    `).get('parent') as { project_path: string; is_worktree: number; worktree_path: string | null }
    expect(row.project_path).toBe(TEST_CWD)
    expect(row.is_worktree).toBe(1)
    expect(row.worktree_path).toBe(parentWt)
    rmSync(parentWt, { recursive: true, force: true })
  })

  it('does not register a managed ~/.worktrees path when main-dir lookup fails', async () => {
    const { homedir } = await import('os')
    const managedWt = mkdtempSync(join(homedir(), '.worktrees', 'collab-managed-'))
    try {
      state.projects = [{ path: TEST_CWD }]
      // Simulate a stale / unreadable worktree: no main-dir mapping.
      const parent = fakeSession('parent', { cwd: managedWt, projectPath: TEST_CWD })
      const { host, createSession } = fakeHost(parent)

      await startChild(managedWt, host, parent)

      expect(state.projects.map((p) => p.path)).toEqual([TEST_CWD])
      expect(createSession.mock.calls[0][0].projectPath).toBe(TEST_CWD)
    } finally {
      rmSync(managedWt, { recursive: true, force: true })
    }
  })

  it('cuts a child worktree while parent is already in a worktree without registering either', async () => {
    const parentWorktree = mkdtempSync(join(tmpdir(), 'parent-wt-'))
    const childWorktree = join(tmpdir(), 'child-wt-fresh')
    state.projects = [{ path: TEST_CWD }]
    state.mainWorktreeByPath.set(parentWorktree, TEST_CWD)
    state.activateWorktree.mockResolvedValue({ ok: true, path: childWorktree, recordedBranch: 'review' })
    const parent = fakeSession('parent', { cwd: parentWorktree, projectPath: TEST_CWD })
    const { host, createSession } = fakeHost(parent)

    await startChild(parentWorktree, host, parent, {
      worktree: { enabled: true, baseBranch: 'main', mode: 'branch', branchName: 'review-g1' },
    })

    expect(state.projects).toEqual([{ path: TEST_CWD }])
    expect(createSession.mock.calls[0][0].projectPath).toBe(TEST_CWD)
    expect(createSession.mock.calls[0][0].cwd).toBe(childWorktree)
    rmSync(parentWorktree, { recursive: true, force: true })
  })

  it('registers a genuinely new project when the agent points cwd outside every open project', async () => {
    // Agents are allowed to open a separate project (other repo / scratch).
    // Only same-repo worktree leaves must not become projects.
    const otherRepo = mkdtempSync(join(tmpdir(), 'collab-other-repo-'))
    state.projects = [{ path: TEST_CWD }]
    const parent = fakeSession('parent')
    const { host, createSession } = fakeHost(parent)

    await startChild(otherRepo, host, parent)

    expect(state.projects.map((p) => p.path)).toContain(otherRepo)
    expect(createSession.mock.calls[0][0].projectPath).toBe(otherRepo)
    expect(createSession.mock.calls[0][0].cwd).toBe(otherRepo)
    rmSync(otherRepo, { recursive: true, force: true })
  })

  it('registers the main checkout when cwd is a worktree of an unopened repo', async () => {
    // Worktree leaf of a repo not yet in the sidebar → open main, not the leaf.
    const { realpathSync } = await import('fs')
    const mainRepo = mkdtempSync(join(tmpdir(), 'collab-unopened-main-'))
    const leaf = mkdtempSync(join(tmpdir(), 'collab-unopened-wt-'))
    const mainCanon = realpathSync(mainRepo)
    const leafCanon = realpathSync(leaf)
    state.projects = [{ path: TEST_CWD }]
    // Map both raw and resolved keys — resolveCwd normalizes the path.
    state.mainWorktreeByPath.set(leaf, mainRepo)
    state.mainWorktreeByPath.set(leafCanon, mainRepo)
    const parent = fakeSession('parent')
    const { host, createSession } = fakeHost(parent)

    await startChild(leaf, host, parent)

    expect(state.projects.map((p) => p.path)).toContain(mainCanon)
    expect(state.projects.map((p) => p.path)).not.toContain(leaf)
    expect(state.projects.map((p) => p.path)).not.toContain(leafCanon)
    expect(createSession.mock.calls[0][0].projectPath).toBe(mainCanon)
    expect(createSession.mock.calls[0][0].cwd).toBe(leaf)
    rmSync(mainRepo, { recursive: true, force: true })
    rmSync(leaf, { recursive: true, force: true })
  })

  it('registers a new project then cuts a worktree under it', async () => {
    const otherRepo = mkdtempSync(join(tmpdir(), 'collab-new-proj-src-'))
    const childWorktree = join(tmpdir(), 'collab-new-proj-wt')
    state.projects = [{ path: TEST_CWD }]
    state.activateWorktree.mockResolvedValue({ ok: true, path: childWorktree, recordedBranch: 'feat' })
    const parent = fakeSession('parent')
    const { host, createSession } = fakeHost(parent)

    await startChild(otherRepo, host, parent, {
      worktree: { enabled: true, baseBranch: 'main', mode: 'branch', branchName: 'new-proj-wt' },
    })

    expect(state.projects.map((p) => p.path)).toContain(otherRepo)
    expect(createSession.mock.calls[0][0].projectPath).toBe(otherRepo)
    expect(createSession.mock.calls[0][0].cwd).toBe(childWorktree)
    rmSync(otherRepo, { recursive: true, force: true })
  })

  it('does not register when the agent points cwd at an existing managed worktree', async () => {
    // Parent is on the main project; agent (or a prior start result) sets cwd to
    // an existing SuperOne worktree path without worktree.enabled.
    // Real-world pattern (VibeInspo): Reviewer grants use implementer worktree
    // as cwd so they can read that tree — host must file under main, not spawn
    // a sidebar project named like `tjdllgg-735f677`.
    const { homedir } = await import('os')
    const managedRoot = join(homedir(), '.worktrees')
    mkdirSync(managedRoot, { recursive: true })
    const existingWt = mkdtempSync(join(managedRoot, 'agent-cwd-wt-'))
    try {
      state.projects = [{ path: TEST_CWD }]
      state.mainWorktreeByPath.set(existingWt, TEST_CWD)
      const parent = fakeSession('parent')
      const { host, createSession } = fakeHost(parent)

      await startChild(existingWt, host, parent)

      expect(state.projects.map((p) => p.path)).toEqual([TEST_CWD])
      expect(createSession.mock.calls[0][0].projectPath).toBe(TEST_CWD)
      expect(createSession.mock.calls[0][0].cwd).toBe(existingWt)
      // DB row: project = main, is_worktree + worktree_path even without worktree.enabled
      const row = state.db!.prepare(`
        SELECT p.path AS project_path, s.is_worktree, s.worktree_path
        FROM sessions s JOIN projects p ON p.id = s.project_id
        WHERE s.id != ?
      `).get('parent') as { project_path: string; is_worktree: number; worktree_path: string | null }
      expect(row.project_path).toBe(TEST_CWD)
      expect(row.is_worktree).toBe(1)
      expect(row.worktree_path).toBe(existingWt)
    } finally {
      rmSync(existingWt, { recursive: true, force: true })
    }
  })

  it('restores the active session of the project it actually joined', async () => {
    state.projects = [{ path: TEST_CWD }, { path: OTHER_PROJECT }]
    const parent = fakeSession('parent')
    const { host, activeIn, sessions } = fakeHost(parent)
    // Another session already owns routing in the project the child will join.
    const incumbent = fakeSession('incumbent')
    sessions.set('incumbent', incumbent)
    host.setActiveSession(OTHER_PROJECT, 'incumbent')

    await startChild(OTHER_PROJECT, host, parent)

    expect(activeIn(OTHER_PROJECT)).toBe('incumbent')
    expect(activeIn(TEST_CWD)).toBe('parent')
  })
})

describe('spawning a child on another machine', () => {
  const ORIGIN = 'git@github.com:acme/app.git'
  let repo: string
  let calls: Record<string, unknown[]>
  let order: string[]
  let remoteProjects: Array<{ projectId: string; path: string; name: string; extraDirs: string[]; repoIdentity: string | null }>
  let cloneReuses: boolean
  let remoteSession: { status: string; pendingInteraction: unknown; title?: string; projectId?: string; harnessId?: string; providerId?: string }
  /** Rejects `collaboration.linkExternalPeer` like a node that does not serve it. */
  let linkUnsupported: boolean
  /** The target's own agent catalog; 'unsupported' is a node too old to serve one. */
  let remoteProfiles: SessionAgentProfile[] | 'unsupported'
  /** Thrown by createSession after the call is recorded. Null creates `remote-child`. */
  let createError: Error | null
  /** The node cannot cut worktrees and the child runs in the project checkout. */
  let worktreeUnsupported: boolean
  /** Path the fake node returns from activateWorktree. A retry can cut a new one. */
  let worktreePath: string

  function git(...args: string[]) {
    execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' })
  }

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'collab-remote-'))
    git('init', '-q')
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'local only')
    git('remote', 'add', 'origin', ORIGIN)
    state.projects.push({ path: repo })
    calls = { clone: [], fetch: [], activateWorktree: [], createSession: [], send: [], rollback: [], eventHead: [], grantAtCreate: [], link: [] }
    linkUnsupported = false
    order = []
    cloneReuses = false
    remoteProjects = []
    remoteSession = { status: 'streaming', pendingInteraction: null }
    remoteProfiles = 'unsupported'
    createError = null
    worktreeUnsupported = false
    worktreePath = '/Users/b/.worktrees/app/1'
    const port: RemoteCollaborationPort = {
      listProfiles: async () => {
        if (remoteProfiles === 'unsupported') {
          throw Object.assign(new Error('unsupported method: collaboration.listProfiles'), { code: 'not_found', details: { unsupported: true } })
        }
        return remoteProfiles
      },
      listEnvironments: async () => [
        { environmentId: 'env-b', connectionId: 'conn-b', label: 'Studio Mac', connected: true, harnessIds: ['claude'] },
        { environmentId: 'env-off', connectionId: 'conn-off', label: 'Laptop', connected: false, harnessIds: ['claude'] },
      ],
      listProjects: async () => remoteProjects,
      projectsDir: async () => '~/SuperOne/Projects',
      clone: async (_connectionId, input) => {
        calls.clone.push(input)
        const project = { projectId: 'p-cloned', path: '/Users/b/SuperOne/Projects/app', name: 'app', extraDirs: [], repoIdentity: 'git:https://github.com/acme/app' }
        remoteProjects.push(project)
        return cloneReuses ? { ...project, reused: true } : project
      },
      activateWorktree: async (_connectionId, projectId, input) => {
        order.push('activate')
        calls.activateWorktree.push({ projectId, ...input })
        if (worktreeUnsupported) {
          throw Object.assign(new Error('unsupported method: git.worktreeActivate'), { code: 'not_found', details: { unsupported: true } })
        }
        return { path: worktreePath }
      },
      rollbackWorktree: async (_connectionId, input) => {
        order.push('rollback')
        calls.rollback.push(input)
      },
      createSession: async (_connectionId, input) => {
        order.push('create')
        calls.createSession.push(input)
        const row = state.db!.prepare(
          "SELECT config_json FROM session_collaboration_grants WHERE parent_session_id = 'parent'",
        ).get() as { config_json: string } | undefined
        if (row) calls.grantAtCreate.push(row.config_json)
        if (createError) throw createError
        return { sessionId: 'remote-child' }
      },
      fetch: async (_connectionId, projectId) => { calls.fetch.push(projectId) },
      send: async (_connectionId, input) => { calls.send.push(input) },
      getSession: async () => remoteSession,
      linkExternalPeer: async (_connectionId, input) => {
        calls.link.push(input)
        if (linkUnsupported) {
          throw Object.assign(new Error('unsupported method: collaboration.linkExternalPeer'), { code: 'not_found', details: { unsupported: true } })
        }
      },
      eventHead: async () => {
        order.push('eventHead')
        calls.eventHead.push('41')
        return '41'
      },
      listEvents: async () => [],
      watchEvents: async () => () => {},
      onConnectionChange: () => () => {},
    }
    setRemoteCollaborationPort(port)
  })

  afterEach(() => {
    setRemoteCollaborationPort(null)
    rmSync(repo, { recursive: true, force: true })
  })

  function remoteParent() {
    const parent = fakeSession('parent', { cwd: repo, projectPath: repo })
    const fixture = fakeHost(parent)
    state.sessionHost = fixture.host
    return { parent, ...fixture }
  }

  async function requestRemote(
    parent: Session,
    host: SessionManager,
    environment = 'env-b',
    options: { config?: Record<string, unknown>; confirm?: Record<string, unknown>; launch?: Record<string, unknown> } = {},
  ) {
    const promise = requestSessionAgents(parent.id, {
      launches: [{ launchId: 'remote', agentId: 'claude-base', environment, summary: 'Build it', title: 'Builder', ...(options.config ? { config: options.config } : {}), ...options.launch }],
    }, host)
    await vi.waitFor(() => expect(parent.emitHostEvent).toHaveBeenCalled())
    const event = (parent.emitHostEvent as ReturnType<typeof vi.fn>).mock.calls[0][0] as AgentEvent
    if (event.type !== 'permission_request') throw new Error('Expected permission request')
    const launches = event.request.sessionAgentsConfirm!.launches
    const confirmed = launches.map((launch) => ({ ...launch, config: { ...launch.config, ...options.confirm } }))
    resolveSessionAgentsConfirm(event.request.requestId, 'accept', { [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify(confirmed) })
    await promise
    return launches[0]
  }

  const STUDIO_CLAUDE: SessionAgentProfile = {
    id: 'claude-base',
    name: 'Claude',
    harnessId: 'claude',
    defaultConfig: { model: 'claude-sonnet', effort: 'high' },
    models: [{ id: 'claude-sonnet', name: 'Sonnet' }, { id: 'claude-opus', name: 'Opus' }],
    efforts: ['medium', 'high'],
    apiProviders: [{ id: 'cred-studio', name: 'Anthropic', keyName: 'Studio key' }],
  }

  it('lists the machines a child can run on with the agents they have ready', async () => {
    const listed = await listCollaborationAgents()
    expect(listed).toMatchObject({ ok: true, value: { environments: [
      { environmentId: 'env-b', label: 'Studio Mac', agents: [expect.objectContaining({ id: 'claude-base' })] },
    ] } })
  })

  it('lists only what picks an agent, and its launch options once asked by id', async () => {
    remoteProfiles = [STUDIO_CLAUDE, { ...STUDIO_CLAUDE, id: 'claude-custom', name: 'Custom' }]
    const listed = await listCollaborationAgents()
    expect(listed).toMatchObject({ ok: true, value: {
      agents: [{ id: 'claude-base', name: 'Claude', harnessId: 'claude', description: expect.any(String) }],
      // Only base profiles: a remote launch runs the target's base provider.
      environments: [{ environmentId: 'env-b', label: 'Studio Mac', agents: [{ id: 'claude-base', name: 'Claude', harnessId: 'claude' }] }],
    } })
    expect((listed as { value: { agents: object[] } }).value.agents[0]).not.toHaveProperty('models')

    expect(await listCollaborationAgents({ id: 'claude-base', environment: 'env-b' })).toEqual({ ok: true, value: {
      id: 'claude-base', name: 'Claude', harnessId: 'claude', defaultConfig: STUDIO_CLAUDE.defaultConfig, models: STUDIO_CLAUDE.models, efforts: STUDIO_CLAUDE.efforts, apiProviders: STUDIO_CLAUDE.apiProviders,
    } })
    const local = await listCollaborationAgents({ id: 'claude-base' })
    expect(local).toMatchObject({ ok: true, value: { id: 'claude-base', defaultConfig: expect.any(Object), models: expect.any(Array), apiProviders: expect.any(Array) } })
    expect((local as { value: object }).value).not.toHaveProperty('brandKey')
  })

  it('points an unknown id back at the list', async () => {
    expect(await listCollaborationAgents({ id: 'nope' })).toEqual({
      ok: false, error: 'Unknown agent nope. Call session_collab_list_agents without id to see the available agents.',
    })
    expect(await listCollaborationAgents({ id: 'claude-custom', environment: 'env-b' })).toMatchObject({
      ok: false, error: expect.stringMatching(/not available on environment env-b.*environments\[\]\.agents/),
    })
  })

  it('returns the target defaultConfig, including its permission mode, when asked by id', async () => {
    const studio = {
      ...STUDIO_CLAUDE,
      defaultConfig: { ...STUDIO_CLAUDE.defaultConfig, permissionMode: 'bypassPermissions' as const, sandboxMode: 'auto' as const },
    }
    remoteProfiles = [studio]
    expect(await listCollaborationAgents({ id: 'claude-base', environment: 'env-b' })).toMatchObject({
      ok: true,
      value: { defaultConfig: { permissionMode: 'bypassPermissions', sandboxMode: 'auto' } },
    })
  })

  it('starts a remote child on the target harness permission default when the agent omits it', async () => {
    remoteProfiles = [{
      ...STUDIO_CLAUDE,
      defaultConfig: { ...STUDIO_CLAUDE.defaultConfig, permissionMode: 'bypassPermissions' as const, sandboxMode: 'auto' as const },
    }]
    const { parent, host } = remoteParent()
    const launch = await requestRemote(parent, host, 'env-b', {
      config: { model: 'claude-opus', effort: 'high' },
    })
    expect(launch.config.permissionMode).toBe('bypassPermissions')
    expect(launch.config.sandboxMode).toBe('auto')
    expect(launch.config.model).toBe('claude-opus')

    await startSessionAgent('parent', { launchId: 'remote', task: 'Implement export' }, host)
    expect(calls.createSession).toEqual([expect.objectContaining({
      options: expect.objectContaining({ permissionMode: 'bypassPermissions', sandboxMode: 'auto', model: 'claude-opus' }),
    })])
  })

  it('keeps an explicit remote permission mode ahead of the target default', async () => {
    remoteProfiles = [{
      ...STUDIO_CLAUDE,
      defaultConfig: { ...STUDIO_CLAUDE.defaultConfig, permissionMode: 'bypassPermissions' as const, sandboxMode: 'auto' as const },
    }]
    const { parent, host } = remoteParent()
    const launch = await requestRemote(parent, host, 'env-b', {
      config: { permissionMode: 'plan', sandboxMode: 'on' },
    })
    expect(launch.config.permissionMode).toBe('plan')
    expect(launch.config.sandboxMode).toBe('on')
  })

  it('creates the child on the model and key picked from the target catalog', async () => {
    remoteProfiles = [STUDIO_CLAUDE]
    const { parent, host } = remoteParent()
    const launch = await requestRemote(parent, host, 'env-b', {
      config: { apiProviderId: 'cred-studio' },
      confirm: { model: 'claude-opus', effort: 'medium' },
    })
    expect(launch.config.apiProviderId).toBe('cred-studio')
    await startSessionAgent('parent', { launchId: 'remote', task: 'Implement export' }, host)
    expect(calls.createSession).toEqual([expect.objectContaining({
      options: expect.objectContaining({ model: 'claude-opus', effort: 'medium', apiProviderId: 'cred-studio' }),
    })])
    // Turns run on the session's live settings, which the user may switch on the node.
    for (const key of ['model', 'effort', 'apiProviderId', 'permissionMode']) expect(calls.send[0]).not.toHaveProperty(key)
  })

  it('refuses a key or model the target does not have, and a key on a machine that cannot list any', async () => {
    remoteProfiles = [STUDIO_CLAUDE]
    const { parent, host } = remoteParent()
    await expect(requestSessionAgents(parent.id, {
      launches: [{ agentId: 'claude-base', environment: 'env-b', summary: 'Build it', config: { apiProviderId: 'cred-local' } }],
    }, host)).rejects.toThrow(/Unknown apiProviderId for agent claude-base: cred-local/)
    await expect(requestRemote(parent, host, 'env-b', { confirm: { model: 'gpt-5' } }))
      .rejects.toThrow(/Model gpt-5 is not available for claude-base on Studio Mac/)

    remoteProfiles = 'unsupported'
    await expect(requestSessionAgents(parent.id, {
      launches: [{ agentId: 'claude-base', environment: 'env-b', summary: 'Build it', config: { apiProviderId: 'cred-studio' } }],
    }, host)).rejects.toThrow(/cannot list its provider keys/)
  })

  it('matches the target checkout by origin and shows what the child will not see', async () => {
    remoteProjects.push({ projectId: 'p-app', path: '/Users/b/code/app', name: 'app', extraDirs: [], repoIdentity: 'git:https://github.com/Acme/app.git' })
    execFileSync('sh', ['-c', `echo x > ${join(repo, 'dirty.txt')}`])
    const { parent, host } = remoteParent()
    const launch = await requestRemote(parent, host)
    expect(launch.config.remote).toEqual({
      environmentId: 'env-b',
      label: 'Studio Mac',
      repository: 'github.com/acme/app',
      cloneUrl: ORIGIN,
      projectId: 'p-app',
      projectPath: '/Users/b/code/app',
      baseRef: 'origin/HEAD',
      unpushedCommits: 1,
      uncommittedChanges: 1,
    })
    expect(launch.config.cwd).toBeUndefined()
    // This machine's model defaults name its own catalog; the target uses its own.
    expect(launch.config.model).toBeUndefined()

    await startSessionAgent('parent', { launchId: 'remote', task: 'Implement export' }, host)
    // The existing checkout is brought up to date before the worktree is cut from it.
    expect(calls.fetch).toEqual(['p-app'])
    expect(calls.clone).toEqual([])
  })

  it('plans a clone into the target projects directory when it lacks the repository', async () => {
    const { parent, host } = remoteParent()
    const launch = await requestRemote(parent, host)
    expect(launch.config.remote).toMatchObject({ cloneInto: '~/SuperOne/Projects' })
    expect(launch.config.remote?.projectId).toBeUndefined()
  })

  it('refuses a project without an origin remote and a disconnected machine', async () => {
    const { parent, host } = remoteParent()
    const request = (environment: string) => requestSessionAgents(parent.id, {
      launches: [{ agentId: 'claude-base', environment, summary: 'Build it', name: 'Builder', role: 'Implementer' }],
    }, host)
    await expect(request('env-off')).rejects.toThrow(/Laptop is not connected/)
    git('remote', 'remove', 'origin')
    await expect(request('env-b')).rejects.toThrow(/no origin remote/)
    expect(parent.emitHostEvent).not.toHaveBeenCalled()
  })

  it('clones, cuts a worktree branch and creates the child with its external parent, then sends the task', async () => {
    const { parent, host } = remoteParent()
    await requestRemote(parent, host)
    const result = resultJson(await startSessionAgent('parent', { launchId: 'remote', task: 'Implement export' }, host))

    expect(result).toMatchObject({ status: 'started', sessionId: 'remote-child', environmentId: 'env-b', machine: 'Studio Mac' })
    expect(calls.clone).toEqual([{ remoteUrl: ORIGIN, parentPath: '~/SuperOne/Projects' }])
    const grant = state.db!.prepare(
      "SELECT credential_hash, config_json FROM session_collaboration_grants WHERE child_session_id = 'remote-child'",
    ).get() as { credential_hash: string; config_json: string }
    const branch = `superone/builder-${grant.credential_hash}`
    expect(calls.activateWorktree).toEqual([expect.objectContaining({
      projectId: 'p-cloned',
      baseBranch: 'origin/HEAD',
      mode: 'branch',
      branchName: branch,
      ifExists: 'recreate-clean',
      commandKey: `collab-wt:${grant.credential_hash}`,
    })])
    expect(order).toEqual(['eventHead', 'activate', 'create'])
    expect(calls.createSession).toEqual([expect.objectContaining({
      environmentId: 'env-b',
      projectId: 'p-cloned',
      providerId: 'claude-base',
      cwd: '/Users/b/.worktrees/app/1',
      externalParentSessionId: 'parent',
      externalParentGrantId: grant.credential_hash,
      commandKey: `collab-session:${grant.credential_hash}`,
      systemPromptAppend: expect.stringContaining('child session of SuperOne session parent'),
    })])
    // The checkout and the event head are durable before the session exists.
    expect(JSON.parse(calls.grantAtCreate[0] as string).remote).toMatchObject({
      eventCursor: '41',
      cwd: '/Users/b/.worktrees/app/1',
      branch,
    })
    expect(calls.send).toEqual([expect.objectContaining({ sessionId: 'remote-child', text: 'Implement export' })])
    expect(calls.fetch).toEqual([])
    expect(calls.rollback).toEqual([])
    expect(host.createSession).not.toHaveBeenCalled()
    expect(result.config).toMatchObject({ cwd: '/Users/b/.worktrees/app/1', branch })
    expect(JSON.parse(grant.config_json).remote).toMatchObject({
      eventCursor: '41',
      projectPath: '/Users/b/SuperOne/Projects/app',
      cwd: '/Users/b/.worktrees/app/1',
      branch,
    })

    // A retry neither creates a second child nor redelivers the task, and still reports the checkout.
    const again = resultJson(await startSessionAgent('parent', { launchId: 'remote' }, host))
    expect(again).toMatchObject({ reused: true, config: { cwd: '/Users/b/.worktrees/app/1', branch } })
    expect(calls.createSession).toHaveLength(1)
    expect(calls.send).toHaveLength(1)
    expect(calls.activateWorktree).toHaveLength(1)
  })

  it('ignores a caller branch name and names the checkout from the grant', async () => {
    const { parent, host } = remoteParent()
    const launch = await requestRemote(parent, host, 'env-b', {
      config: { worktree: { enabled: true, baseBranch: 'main', mode: 'branch', branchName: 'feat/hijack' } },
    })
    expect(launch.config.worktree).toBeUndefined()
    await startSessionAgent('parent', { launchId: 'remote', task: 'Implement export' }, host)
    const branchName = (calls.activateWorktree[0] as { branchName: string }).branchName
    expect(branchName).not.toContain('hijack')
    expect(branchName).toMatch(/^superone\/builder-[0-9a-f-]{36}$/)
  })

  it('runs in the project checkout when the node cannot cut worktrees', async () => {
    worktreeUnsupported = true
    const { parent, host } = remoteParent()
    await requestRemote(parent, host)
    const result = resultJson(await startSessionAgent('parent', { launchId: 'remote', task: 'Implement export' }, host))
    expect(result.config).toMatchObject({ cwd: '/Users/b/SuperOne/Projects/app' })
    expect(result.config.branch).toBeUndefined()
    expect(calls.createSession).toEqual([expect.objectContaining({ cwd: '/Users/b/SuperOne/Projects/app' })])
    expect(calls.rollback).toEqual([])
    const grant = state.db!.prepare(
      "SELECT config_json FROM session_collaboration_grants WHERE child_session_id = 'remote-child'",
    ).get() as { config_json: string }
    expect(JSON.parse(grant.config_json).remote).toMatchObject({
      cwd: '/Users/b/SuperOne/Projects/app',
      branch: null,
    })
  })

  it('rolls the worktree back only when session creation is rejected, then cuts a fresh one', async () => {
    createError = Object.assign(new Error('harness not ready: claude'), {
      code: 'failed_precondition',
      rpcError: true,
      transport: false,
    })
    const { parent, host } = remoteParent()
    await requestRemote(parent, host)
    const failed = resultJson(await startSessionAgent('parent', { launchId: 'remote', task: 'Implement export' }, host))
    expect(failed).toMatchObject({ status: 'error', message: 'harness not ready: claude' })
    const grantId = (state.db!.prepare(
      "SELECT credential_hash FROM session_collaboration_grants WHERE parent_session_id = 'parent'",
    ).get() as { credential_hash: string }).credential_hash
    expect(calls.rollback).toEqual([expect.objectContaining({
      projectId: 'p-cloned',
      path: '/Users/b/.worktrees/app/1',
      branchName: `superone/builder-${grantId}`,
      grantId,
      commandKey: `collab-wt-rollback:${grantId}:/Users/b/.worktrees/app/1`,
    })])
    const stored = () => JSON.parse((state.db!.prepare(
      "SELECT config_json FROM session_collaboration_grants WHERE parent_session_id = 'parent'",
    ).get() as { config_json: string }).config_json).remote
    expect(stored().cwd).toBeUndefined()
    expect(stored().branch).toBeUndefined()
    expect(stored().eventCursor).toBe('41')

    worktreePath = '/Users/b/.worktrees/app/2'
    const failedAgain = resultJson(await startSessionAgent('parent', { launchId: 'remote', task: 'Implement export' }, host))
    expect(failedAgain).toMatchObject({ status: 'error', message: 'harness not ready: claude' })
    expect(calls.rollback[1]).toMatchObject({
      path: '/Users/b/.worktrees/app/2',
      commandKey: `collab-wt-rollback:${grantId}:/Users/b/.worktrees/app/2`,
    })
    expect(stored().cwd).toBeUndefined()
    expect(stored().eventCursor).toBe('41')
    expect(calls.eventHead).toHaveLength(1)

    createError = null
    worktreePath = '/Users/b/.worktrees/app/3'
    const started = resultJson(await startSessionAgent('parent', { launchId: 'remote', task: 'Implement export' }, host))
    expect(calls.eventHead).toHaveLength(1)
    expect(calls.activateWorktree).toHaveLength(3)
    expect(started.config).toMatchObject({ cwd: '/Users/b/.worktrees/app/3', branch: `superone/builder-${grantId}` })
  })

  it('keeps the checkout when session creation times out and retries the same one', async () => {
    createError = Object.assign(new Error('rpc timeout: session.create'), {
      code: 'deadline_exceeded',
      transport: false,
    })
    const { parent, host } = remoteParent()
    await requestRemote(parent, host)
    const failed = resultJson(await startSessionAgent('parent', { launchId: 'remote', task: 'Implement export' }, host))
    expect(failed).toMatchObject({ status: 'error', message: 'rpc timeout: session.create' })
    expect(calls.rollback).toEqual([])
    const grantId = (state.db!.prepare(
      "SELECT credential_hash FROM session_collaboration_grants WHERE parent_session_id = 'parent'",
    ).get() as { credential_hash: string }).credential_hash
    const stored = () => JSON.parse((state.db!.prepare(
      "SELECT config_json FROM session_collaboration_grants WHERE parent_session_id = 'parent'",
    ).get() as { config_json: string }).config_json).remote
    expect(stored()).toMatchObject({
      eventCursor: '41',
      cwd: '/Users/b/.worktrees/app/1',
      branch: `superone/builder-${grantId}`,
    })

    createError = null
    const started = resultJson(await startSessionAgent('parent', { launchId: 'remote', task: 'Implement export' }, host))
    expect(calls.eventHead).toHaveLength(1)
    expect(calls.activateWorktree).toHaveLength(1)
    expect(calls.createSession).toHaveLength(2)
    expect(calls.createSession[1]).toMatchObject({
      cwd: '/Users/b/.worktrees/app/1',
      commandKey: `collab-session:${grantId}`,
    })
    expect(started.config).toMatchObject({ cwd: '/Users/b/.worktrees/app/1', branch: `superone/builder-${grantId}` })
  })

  it('fetches a checkout the clone found already on disk before cutting the worktree', async () => {
    // An unregistered checkout of the same origin from an earlier clone.
    cloneReuses = true
    const { parent, host } = remoteParent()
    await requestRemote(parent, host)
    await startSessionAgent('parent', { launchId: 'remote', task: 'Implement export' }, host)
    expect(calls.clone).toHaveLength(1)
    expect(calls.fetch).toEqual(['p-cloned'])
  })

  it('does not use an agent retrieve as notification admission acknowledgement', async () => {
    const { parent, host } = remoteParent()
    await requestRemote(parent, host)
    await startSessionAgent('parent', { launchId: 'remote', task: 'Implement export' }, host)
    const config = () => JSON.parse((state.db!.prepare("SELECT config_json FROM session_collaboration_grants WHERE child_session_id = 'remote-child'")
      .get() as { config_json: string }).config_json)
    state.db!.prepare("UPDATE session_collaboration_grants SET config_json = ? WHERE child_session_id = 'remote-child'")
      .run(JSON.stringify({ ...config(), pendingStopWake: { key: '50', status: 'idle', lastAttemptAt: 0 } }))

    // Its machine cannot say: the parent has not seen the stop.
    remoteSession = null as unknown as typeof remoteSession
    expect(resultJson(await retrieveSessionMessages('parent', {}, host)).peers[0].state).toBe('unreachable')
    expect(config().pendingStopWake).toBeDefined()

    remoteSession = { status: 'idle', pendingInteraction: null }
    expect(resultJson(await retrieveSessionMessages('parent', {}, host)).peers[0].state).toBe('idle')
    expect(config().pendingStopWake).toMatchObject({ key: '50' })
  })

  it('continues a remote child on its machine and moves its channel and event watch there', async () => {
    const { parent, host } = remoteParent()
    await requestRemote(parent, host)
    await startSessionAgent('parent', { launchId: 'remote', task: 'Implement export' }, host)
    collaborationWakeQueue(host)
    const { continueRemoteChild } = await import('./collaboration-remote-continuation')

    remoteSession = { status: 'streaming', pendingInteraction: null }
    await expect(continueRemoteChild('conn-b', 'remote-child', async () => ({ sessionId: 'never' })))
      .rejects.toThrow(/is working/)

    remoteSession = { status: 'idle', pendingInteraction: null }
    const launches: unknown[] = []
    const created = await continueRemoteChild('conn-b', 'remote-child', async (launch) => {
      launches.push(launch)
      return { sessionId: 'remote-next' }
    })

    expect(created.sessionId).toBe('remote-next')
    expect(launches).toEqual([{ systemPromptAppend: expect.stringContaining('parent'), externalParent: { sessionId: 'parent' } }])
    const grant = collaborationStore().spawnGrantForChild('remote-next')!
    expect(JSON.parse(grant.config_json).remote).toMatchObject({ environmentId: 'env-b', eventCursor: '41' })
    // The parent still names the old child; the wake waits for the successor's
    // first turn (the user's), then goes to it on its machine.
    await sendSessionMessage('parent', { to: 'remote-child', content: 'Also add tests' }, host)
    const sends = calls.send.length
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls.send).toHaveLength(sends)
    collaborationWakeQueue(host).observe('remote-next', { type: 'message_complete', messageId: 'first' })
    await vi.waitFor(() => expect(calls.send.at(-1)).toMatchObject({ sessionId: 'remote-next' }))
    const read = await runRemoteChildMailboxTool('env-b', 'remote-next', 'session_collab_retrieve', {})
    expect(resultJson(read.reply).messages.map((m: { content: string }) => m.content)).toEqual(['Also add tests'])
  })

  it('runs the remote child mailbox tools against this mailbox, both ways', async () => {
    const { parent, host } = remoteParent()
    await requestRemote(parent, host)
    await startSessionAgent('parent', { launchId: 'remote', task: 'Implement export' }, host)

    // Child → parent arrives as a Host Action from the child's machine and wakes the parent.
    const sent = await runRemoteChildMailboxTool('env-b', 'remote-child', 'session_collab_send', { content: 'Pushed superone/builder' })
    expect(resultJson(sent.reply).status).toBe('sent')
    expect(parent.admitTaskNotification).toHaveBeenCalledWith(expect.stringContaining('Builder'), {
      clientMessageId: expect.stringContaining('collab-message:'), onInputAccepted: expect.any(Function),
      beforeInput: expect.any(Function),
    })
    const parentRead = resultJson(await retrieveSessionMessages('parent', {}, host))
    expect(parentRead.messages.map((m: { content: string }) => m.content)).toEqual(['Pushed superone/builder'])
    expect(parentRead.peers[0]).toMatchObject({ sessionId: 'remote-child', relation: 'child', state: 'running' })

    // Parent → child is queued here and wakes the child through its machine.
    await sendSessionMessage('parent', { to: 'remote-child', content: 'Also add tests' }, host)
    await vi.waitFor(() => expect(calls.send).toHaveLength(2))
    expect(calls.send[1]).toMatchObject({
      sessionId: 'remote-child', text: expect.stringContaining('session_collab_retrieve'), source: 'task-notification',
    })
    expect(calls.send[1]).not.toHaveProperty('permissionMode')
    const childRead = await runRemoteChildMailboxTool('env-b', 'remote-child', 'session_collab_retrieve', {})
    expect(resultJson(childRead.reply).messages.map((m: { content: string }) => m.content)).toEqual(['Also add tests'])
    // Read for the child only once its machine has the reply.
    const resent = await runRemoteChildMailboxTool('env-b', 'remote-child', 'session_collab_retrieve', {})
    expect(resultJson(resent.reply).messages.map((m: { messageId: string }) => m.messageId))
      .toEqual(resultJson(childRead.reply).messages.map((m: { messageId: string }) => m.messageId))
    resent.onResponded!()
    childRead.onResponded!()
    expect(resultJson((await runRemoteChildMailboxTool('env-b', 'remote-child', 'session_collab_retrieve', {})).reply).messages).toEqual([])

    // Another machine cannot act as this child.
    const forged = await runRemoteChildMailboxTool('env-other', 'remote-child', 'session_collab_send', { content: 'x' })
    expect(forged.reply.isError).toBe(true)
  })

  it('hands off to a session on another machine: no parent there, only the task', async () => {
    const { parent, host } = remoteParent()
    const proposed = await requestRemote(parent, host, 'env-b', { launch: { mode: 'handoff' } })
    expect(proposed).toMatchObject({ mode: 'handoff', config: { remote: { environmentId: 'env-b', label: 'Studio Mac' } } })

    const result = resultJson(await startSessionAgent('parent', { launchId: 'remote', task: 'Ship the export' }, host))
    expect(result).toMatchObject({ status: 'started', mode: 'handoff', sessionId: 'remote-child', environmentId: 'env-b', machine: 'Studio Mac' })
    expect(calls.createSession).toHaveLength(1)
    expect(calls.createSession[0]).not.toHaveProperty('externalParentSessionId')
    expect(calls.createSession[0]).not.toHaveProperty('systemPromptAppend')
    expect(calls.send).toEqual([expect.objectContaining({
      sessionId: 'remote-child',
      text: expect.stringContaining('Ship the export'),
      collaboration: expect.objectContaining({ kind: 'initial_task', fromSessionId: 'parent' }),
    })])
    // Not a channel: no mailbox endpoint here, and the parent cannot message it.
    expect(state.db!.prepare('SELECT 1 FROM sessions WHERE id = ?').get('remote-child')).toBeUndefined()
    expect(resultJson(await sendSessionMessage('parent', { to: 'remote-child', content: 'more' }, host)).status).toBe('error')

    // A retry neither creates nor sends again.
    const retried = resultJson(await startSessionAgent('parent', { launchId: 'remote', task: 'Ship the export' }, host))
    expect(retried).toMatchObject({ status: 'started', sessionId: 'remote-child', reused: true })
    expect(calls.createSession).toHaveLength(1)
    expect(calls.send).toHaveLength(1)
  })

  async function requestRemoteLink(parent: Session, host: SessionManager) {
    remoteSession = { status: 'idle', pendingInteraction: null, title: 'Studio build', projectId: 'p-studio', harnessId: 'codex', providerId: 'codex-base' }
    remoteProjects.push({ projectId: 'p-studio', path: '/Users/b/app', name: 'app', extraDirs: [], repoIdentity: null })
    const promise = requestSessionAgents(parent.id, {
      launches: [{ launchId: 'peer', mode: 'link', sessionId: 'remote-peer', environment: 'env-b', summary: 'Compare notes' }],
    }, host)
    await vi.waitFor(() => expect(parent.emitHostEvent).toHaveBeenCalled())
    const event = (parent.emitHostEvent as ReturnType<typeof vi.fn>).mock.calls[0][0] as AgentEvent
    if (event.type !== 'permission_request') throw new Error('Expected permission request')
    const launches = event.request.sessionAgentsConfirm!.launches
    resolveSessionAgentsConfirm(event.request.requestId, 'accept', { [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify(launches) })
    await promise
    return launches[0]
  }

  it('links a session on another machine and moves its mailbox here', async () => {
    const { parent, host } = remoteParent()
    const proposed = await requestRemoteLink(parent, host)
    expect(proposed).toMatchObject({
      mode: 'link',
      sessionId: 'remote-peer',
      peerTitle: 'Studio build',
      peerProjectPath: '/Users/b/app',
      peerHarnessId: 'codex',
      config: { remotePeer: { environmentId: 'env-b', label: 'Studio Mac', projectPath: '/Users/b/app' } },
    })
    // A hidden row is the peer's mailbox endpoint here.
    expect(state.db!.prepare('SELECT is_hidden FROM sessions WHERE id = ?').get('remote-peer')).toEqual({ is_hidden: 1 })

    const result = resultJson(await startSessionAgent('parent', { launchId: 'peer', task: 'Can you share the build log?' }, host))
    expect(result).toMatchObject({ status: 'linked', sessionId: 'remote-peer', environmentId: 'env-b', machine: 'Studio Mac' })
    const grant = state.db!.prepare(
      "SELECT credential_hash FROM session_collaboration_grants WHERE kind = 'link' AND child_session_id = 'remote-peer'",
    ).get() as { credential_hash: string }
    expect(calls.link).toEqual([{ sessionId: 'remote-peer', peerSessionId: 'parent', grantId: grant.credential_hash }])
    // The opening wakes the peer through its machine, on its own provider.
    await vi.waitFor(() => expect(calls.send).toHaveLength(1))
    expect(calls.send[0]).toMatchObject({ sessionId: 'remote-peer', source: 'task-notification' })
    expect(calls.send[0]).not.toHaveProperty('providerId')

    const opening = await runRemoteChildMailboxTool('env-b', 'remote-peer', 'session_collab_retrieve', {})
    expect(resultJson(opening.reply).messages.map((m: { content: string }) => m.content)).toEqual(['Can you share the build log?'])
    opening.onResponded!()
    const reply = await runRemoteChildMailboxTool('env-b', 'remote-peer', 'session_collab_send', { content: 'Attached.' })
    expect(resultJson(reply.reply).status).toBe('sent')
    const parentRead = resultJson(await retrieveSessionMessages('parent', {}, host))
    expect(parentRead.messages.map((m: { content: string }) => m.content)).toEqual(['Attached.'])
    expect(parentRead.peers[0]).toMatchObject({ sessionId: 'remote-peer', relation: 'link' })
    expect((await runRemoteChildMailboxTool('env-other', 'remote-peer', 'session_collab_send', { content: 'x' })).reply.isError).toBe(true)
  })

  it('reports a machine that cannot link its sessions out, and links once it can', async () => {
    const { parent, host } = remoteParent()
    await requestRemoteLink(parent, host)
    linkUnsupported = true
    const refused = resultJson(await startSessionAgent('parent', { launchId: 'peer', task: 'hi' }, host))
    expect(refused).toMatchObject({ status: 'error', message: expect.stringMatching(/Studio Mac cannot link its sessions/) })
    expect(calls.send).toEqual([])
    linkUnsupported = false
    expect(resultJson(await startSessionAgent('parent', { launchId: 'peer', task: 'hi' }, host))).toMatchObject({ status: 'linked' })
    // The opening's wake reaches the peer through its machine.
    await vi.waitFor(() => expect(calls.send).toHaveLength(1))
  })

  it('refuses a link to a session its machine does not have', async () => {
    const { parent, host } = remoteParent()
    remoteSession = null as unknown as typeof remoteSession
    await expect(requestSessionAgents(parent.id, {
      launches: [{ mode: 'link', sessionId: 'missing', environment: 'env-b', summary: 'x' }],
    }, host)).rejects.toThrow(/Unknown sessionId for link on Studio Mac/)
  })

  it('keeps the remote child out of the local sidebar list', async () => {
    const { parent, host } = remoteParent()
    await requestRemote(parent, host)
    await startSessionAgent('parent', { launchId: 'remote', task: 'Implement export' }, host)
    const row = state.db!.prepare('SELECT is_hidden FROM sessions WHERE id = ?').get('remote-child') as { is_hidden: number }
    expect(row.is_hidden).toBe(1)
  })
})

describe('a child whose parent runs on another machine', () => {
  beforeEach(() => {
    insertSessionRow('external-child', TEST_CWD, 'Builder - Implementer')
    state.db!.prepare('UPDATE sessions SET remote_controller_json = ? WHERE id = ?')
      .run(JSON.stringify({ clientSessionId: 'client-a', label: 'A', externalParent: { sessionId: 'parent-on-a' } }), 'external-child')
    state.requestControllerHostAction.mockReset()
  })

  it('refuses to launch children of its own', async () => {
    const child = fakeSession('external-child')
    const { host } = fakeHost(child)
    const result = await requestSessionAgents('external-child', {
      launches: [{ agentId: 'claude-base', summary: 'x', name: 'n', role: 'r' }],
    }, host)
    expect(result.isError).toBe(true)
    expect(resultJson(result).message).toMatch(/Nested collaboration is not supported/)
    expect(child.emitHostEvent).not.toHaveBeenCalled()
  })

  it('sends and retrieves through its controller instead of this machine\'s mailbox', async () => {
    const reply = { content: [{ type: 'text', text: JSON.stringify({ status: 'sent', messageId: 'm1' }) }] }
    state.requestControllerHostAction.mockResolvedValue({ actionId: 'a1', state: 'succeeded', result: reply })
    const { host } = fakeHost(fakeSession('external-child'))
    const sent = await sendSessionMessage('external-child', { content: 'done' }, host)
    expect(sent).toEqual(reply)
    expect(state.requestControllerHostAction).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'external-child', toolName: 'session_collab_send', args: { content: 'done' },
    }))

    state.requestControllerHostAction.mockResolvedValue({ actionId: 'a2', state: 'cancelled' })
    const read = await retrieveSessionMessages('external-child', {}, host)
    expect(read.isError).toBe(true)
  })
})

registerDefaultProfileScenarios({
  setEnabled: (enabled) => { state.preapprovalEnabled = enabled },
  providers: () => state.providers as unknown as SessionProvider[],
  setDefaults: ({ model, effort, permissionMode, sandboxMode, apiProviderId }) => {
    Object.assign(state.agentPreference.claude, { ...(model ? { defaultModel: model } : {}), ...(effort ? { defaultEffort: effort } : {}), ...(permissionMode ? { defaultPermissionMode: permissionMode } : {}), ...(sandboxMode ? { defaultSandboxMode: sandboxMode } : {}) })
    if (apiProviderId !== undefined) state.defaultChatProviderId = apiProviderId
  },
  setAcpAgent: (id) => { state.agentPreference.acp.selectedAgentId = id },
  enableAntigravity: (enabled) => {
    if (enabled) state.harnessStatuses['acp-antigravity'] = { enabled: true, state: 'ready' }
    else delete state.harnessStatuses['acp-antigravity']
  },
  useReadOnlyCodex: () => {
    state.providers = [{ id: 'codex-base', harnessId: 'codex', name: 'Codex', isBase: true, config: {}, createdAt: 0, updatedAt: 0 }]
    state.resourceCache.codex = { models: [{ id: 'gpt', name: 'GPT', supportedReasoningEfforts: [{ value: 'high' }] }] }
    Object.assign(state.agentPreference.codex, { defaultModel: 'gpt', defaultPermissionPreset: 'read-only' })
  },
  duringProjectResolution: (effect) => { state.resolveMainWorktreeDir.mockImplementationOnce(async (path) => { effect(); return path }) },
  grantCount: () => (state.db!.prepare('SELECT COUNT(*) AS count FROM session_collaboration_grants').get() as { count: number }).count,
})
