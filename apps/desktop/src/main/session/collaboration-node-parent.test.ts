import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SESSION_CONTINUATION_TABLE_DDL, ensureCollaborationGrantUniqueness } from '@superone/runtime/collaboration'
import type { SessionAgentProfile } from '@superone/shared/agent-types'
import type { SessionManager } from './types'

const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  sessionHost: null as unknown,
  /** The desktop's mesh decision for a caller, its targets and the harnesses it runs; a message refuses. */
  meshRefusal: null as null | ((caller: string | null, targets: readonly string[], harnesses: readonly string[]) => string | null),
  /** This desktop's own projects, and what its clone and worktree calls did. */
  localProjects: [] as Array<{ projectId: string; path: string; name: string; extraDirs: string[]; repoIdentity: string | null }>,
  clones: [] as Array<{ remoteUrl: string; parentPath: string }>,
  worktrees: [] as Array<{ folderPath: string; request: Record<string, unknown> }>,
  fetches: [] as string[],
}))

vi.mock('../logger', () => ({ default: { warn: vi.fn(), debug: vi.fn(), info: vi.fn() } }))
vi.mock('../db/database', () => ({ getDb: () => state.db! }))
vi.mock('../mcp/superone-mcp-server', () => ({ getSessionHost: () => state.sessionHost }))
vi.mock('../bots/bot-service', () => ({ getBotService: () => null }))
vi.mock('../environment/environment-host', () => ({
  getEnvironmentHost: () => ({
    getLocalGateway: () => ({ getDescriptor: async () => ({ environmentId: 'env-desk', label: 'Mac' }) }),
    localLabel: async () => 'Mac',
    listProjects: async (connectionId: string) => (connectionId === 'local' ? state.localProjects : []),
    cloneRepository: async (connectionId: string, input: { remoteUrl: string; parentPath: string }) => {
      if (connectionId !== 'local') throw new Error('unexpected remote clone')
      state.clones.push({ remoteUrl: input.remoteUrl, parentPath: input.parentPath })
      state.db!.prepare("INSERT INTO projects (id, path) VALUES ('p-clone', '/desk/SuperOne/Projects/app')").run()
      return { projectId: 'p-clone', path: '/desk/SuperOne/Projects/app', name: 'app', extraDirs: [], repoIdentity: null }
    },
  }),
}))
vi.mock('../git/git-run', () => ({
  gitRun: async (cwd: string, args: string[]) => {
    if (args[0] === 'fetch') state.fetches.push(cwd)
    return ''
  },
}))
vi.mock('../git/worktree-ops', () => ({
  activateWorktree: async (folderPath: string, request: Record<string, unknown>) => {
    state.worktrees.push({ folderPath, request })
    return { ok: true, path: `${folderPath}-wt`, recordedBranch: request.branchName, created: true }
  },
  getWorktreeInfo: async () => null,
  rollbackUnusedDesktopWorktree: async () => {},
  resolveMainWorktreeDir: async (cwd: string) => cwd,
}))
vi.mock('./collaboration-mesh-check', () => ({
  nodeAgentLaunchCheck: async (caller: string | null) => (launches: ReadonlyArray<{ environmentId: string | null; harness?: string }>) => {
    const targets = launches.flatMap((launch) => launch.environmentId ?? [])
    const message = state.meshRefusal?.(caller, targets, launches.flatMap((launch) => launch.harness ?? [])) ?? null
    return message ? { ok: false, message } : { ok: true }
  },
}))
vi.mock('./agent-profiles', () => {
  const profile = {
    id: 'claude-base', name: 'Claude', harnessId: 'claude', brandKey: 'claude', models: [{ id: 'test-model', name: 'Test' }],
    efforts: [], apiProviders: [], defaultConfig: { permissionMode: 'default' },
  }
  return {
    listSessionAgentProfiles: () => [profile],
    findSessionAgentProfile: (profiles: Array<{ id: string }>, id: string) => profiles.find((item) => item.id === id),
    resolveProviderRowId: (id: string) => id,
    sessionAgentLaunchDefaults: () => ({}),
  }
})

import { collaborationStore } from './collaboration-mailbox'
import { ensureRemoteEndpointRow } from './collaboration-remote-endpoint'
import { remoteCollabTarget, setRemoteCollaborationPort, type RemoteCollaborationPort } from './collaboration-remote'
import { collaborationWakeQueue, stopCollaborationWakes } from './collaboration-wakes'
import { runRemoteChildMailboxTool } from './session-collaboration'
import { sendSessionMessage } from './collaboration-messaging'
import { wakeParentOfStoppedChild } from './collaboration-host'
import { nodeSessionAgentEnvironments, runNodeSessionCollabTool } from './collaboration-node-session'
import { continueRemoteChild } from './collaboration-remote-continuation'
import { SESSION_AGENT_LAUNCHES_FIELD } from '@superone/shared/agent-types'

function createSchema(db: Database.Database): void {
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE projects (
      id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT, added_at TEXT, hidden_at TEXT
    );
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id),
      title TEXT, created_at TEXT, last_user_message_at TEXT,
      provider_id TEXT, provider TEXT, provider_session_id TEXT, acp_agent_id TEXT, api_provider_id TEXT, selected_model TEXT, selected_effort TEXT,
      is_worktree INTEGER DEFAULT 0, git_branch TEXT, worktree_path TEXT, is_hidden INTEGER DEFAULT 0, remote_controller_json TEXT, bot_id TEXT
    );
    CREATE TABLE session_collaboration_grants (
      credential_hash TEXT PRIMARY KEY, credential_secret TEXT, credential_hint TEXT NOT NULL,
      parent_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      child_session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL, task TEXT NOT NULL, config_json TEXT NOT NULL,
      task_sent INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, started_at TEXT,
      kind TEXT NOT NULL DEFAULT 'spawn', parent_bot_id TEXT
    );
    CREATE TABLE session_collaboration_messages (
      id TEXT PRIMARY KEY,
      credential_hash TEXT NOT NULL REFERENCES session_collaboration_grants(credential_hash) ON DELETE CASCADE,
      sequence INTEGER NOT NULL,
      sender_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      recipient_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      client_message_id TEXT, content TEXT NOT NULL, created_at TEXT NOT NULL, delivered_at TEXT,
      UNIQUE(credential_hash, sequence), UNIQUE(credential_hash, sender_session_id, client_message_id)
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

function resultJson(result: { content: Array<{ text: string }> }) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tool replies are free-form JSON that assertions read field by field
  return JSON.parse(result.content[0].text) as Record<string, any>
}

/** A session host with no local sessions: every endpoint here runs on another machine. */
function emptyHost(): SessionManager {
  return {
    getSession: () => null,
    resumeSession: () => { throw new Error('not here') },
  } as unknown as SessionManager
}

const NODE_A = { environmentId: 'env-a', label: 'Node A' }
const NODE_B = { environmentId: 'env-b', label: 'Node B' }

let sends: Array<{ connectionId: string } & Record<string, unknown>>
let profiles: SessionAgentProfile[]
let created: Array<Record<string, unknown>>
let linked: Array<Record<string, unknown>>
/** The node's answer to `session.requestAgentsConfirm`; a pending promise keeps the card open. */
let confirmAnswer: (input: { launches: unknown[] }) => Promise<{ action: string; content?: Record<string, unknown> }>
let confirmCalls: Array<Record<string, unknown>>
/** What the parent's node reports of its checkout. */
let parentGit: { upstream?: string | null; unpushedCommits?: number; porcelain?: string }
let parentIdentity: string | null

const ORIGIN = 'git@github.com:acme/app.git'

function fakePort(): RemoteCollaborationPort {
  return {
    listEnvironments: async () => [
      { ...NODE_A, connectionId: 'conn-a', connected: true, harnessIds: ['claude'] },
      { ...NODE_B, connectionId: 'conn-b', connected: true, harnessIds: ['claude'] },
    ],
    listProjects: async (connectionId) => connectionId === 'conn-a'
      ? [{ projectId: 'pa', path: '/a/app', name: 'app', extraDirs: [], repoIdentity: parentIdentity }]
      : [{ projectId: 'pb', path: '/b/app', name: 'app', extraDirs: [], repoIdentity: `git:${ORIGIN}` }],
    projectsDir: async () => '~/SuperOne/Projects',
    clone: async () => { throw new Error('unexpected clone') },
    fetch: async () => {},
    activateWorktree: async () => ({ path: '/b/wt' }),
    listProfiles: async () => profiles,
    createSession: async (_connectionId, input) => {
      created.push(input as unknown as Record<string, unknown>)
      return { sessionId: 'child-b' }
    },
    send: async (connectionId, input) => { sends.push({ connectionId, ...input }) },
    getSession: async (_connectionId, sessionId) => sessionId === 'node-parent'
      ? { status: 'streaming', pendingInteraction: null, title: 'Planner', projectId: 'pa', cwd: '/a/app' }
      : sessionId === 'peer-b'
        ? { status: 'idle', pendingInteraction: null, title: 'Reviewer', projectId: 'pb', harnessId: 'claude', providerId: 'claude-base' }
        : { status: 'idle', pendingInteraction: null },
    gitDivergence: async () => parentGit,
    requestAgentsConfirm: async (_connectionId, input) => {
      confirmCalls.push(input as unknown as Record<string, unknown>)
      return confirmAnswer(input)
    },
    linkExternalPeer: async (connectionId, input) => { linked.push({ connectionId, ...input }) },
    eventHead: async () => '0',
    listEvents: async () => [],
    watchEvents: async () => () => {},
    onConnectionChange: () => () => {},
  }
}

/** A desktop session as the start path drives it: it records the turns it is sent. */
function fakeChild(id: string) {
  const turns: Array<Record<string, unknown>> = []
  return {
    id,
    turns,
    isStreaming: () => false,
    activityStatus: () => 'idle',
    getPendingInteractions: () => [],
    on: () => () => {},
    setTitle: () => {},
    admitTaskNotification: async () => {},
    send: async (input: Record<string, unknown>) => { turns.push(input) },
  }
}

/** A session host that creates sessions here; the node parent still has none. */
function creatingHost() {
  const sessions = new Map<string, ReturnType<typeof fakeChild>>()
  const createdHere: Array<Record<string, unknown>> = []
  const host = {
    getSession: (id: string) => sessions.get(id) ?? null,
    resumeSession: (id: string) => sessions.get(id) ?? null,
    createSession: (input: { id: string } & Record<string, unknown>) => {
      createdHere.push(input)
      const child = fakeChild(input.id)
      sessions.set(input.id, child)
      return child
    },
    getActiveSession: () => null,
    setActiveSession: () => {},
    clearActiveSession: () => {},
    disposeSession: async () => {},
  }
  return { host: host as unknown as SessionManager, sessions, createdHere }
}

beforeEach(() => {
  if (state.db) stopCollaborationWakes()
  state.db?.close()
  state.db = new Database(':memory:')
  createSchema(state.db)
  state.sessionHost = emptyHost()
  sends = []
  profiles = [{ id: 'claude-base', name: 'Claude', harnessId: 'claude', models: [], efforts: [], apiProviders: [], defaultConfig: {} } as unknown as SessionAgentProfile]
  created = []
  linked = []
  confirmCalls = []
  parentGit = { upstream: null, unpushedCommits: 2, porcelain: ' M src/a.ts\n?? notes.md\n' }
  parentIdentity = `git:${ORIGIN}`
  confirmAnswer = async (input) => ({ action: 'accept', content: { [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify(input.launches) } })
  state.meshRefusal = null
  state.localProjects = []
  state.clones = []
  state.worktrees = []
  state.fetches = []
  setRemoteCollaborationPort(fakePort())
})

afterEach(() => {
  setRemoteCollaborationPort(null)
})

describe('a parent on a node that keeps its mailbox here', () => {
  /** node-parent on Node A launched child-b on Node B; the grant names both machines. */
  function seedRemoteFamily(): void {
    ensureRemoteEndpointRow('node-parent', NODE_A, 'Planner')
    ensureRemoteEndpointRow('child-b', NODE_B, 'Builder')
    const store = collaborationStore()
    const grantId = store.createGrant({
      kind: 'spawn',
      parentSessionId: 'node-parent',
      agentId: 'claude-base',
      config: {
        launchId: 'l1',
        title: 'Builder',
        remote: {
          ...NODE_B, repository: 'github.com/acme/app', cloneUrl: 'git@github.com:acme/app.git', baseRef: 'origin/HEAD',
          unpushedCommits: 0, uncommittedChanges: 0, projectPath: '/b/app',
        },
        remoteParent: { ...NODE_A, projectPath: '/a/app', title: 'Planner' },
      },
    })
    store.bindStartedSession(store.grantById(grantId)!, 'child-b', {})
  }

  it('resolves the parent to its machine', () => {
    seedRemoteFamily()
    expect(remoteCollabTarget('node-parent')).toEqual({ environmentId: 'env-a', label: 'Node A', projectPath: '/a/app' })
    expect(remoteCollabTarget('child-b')).toMatchObject({ environmentId: 'env-b' })
  })

  it('hides the endpoint project from the project lists', () => {
    seedRemoteFamily()
    const rows = state.db!.prepare('SELECT path, hidden_at FROM projects').all() as Array<{ path: string; hidden_at: string | null }>
    expect(rows.every((row) => row.hidden_at !== null)).toBe(true)
  })

  it('delivers the child\'s message to the parent on its node, and the parent reads it from there', async () => {
    seedRemoteFamily()
    collaborationWakeQueue(state.sessionHost as SessionManager)

    const sent = await runRemoteChildMailboxTool('env-b', 'child-b', 'session_collab_send', { content: 'Pushed the branch' })
    expect(resultJson(sent.reply).status).toBe('sent')
    // The wake goes to the parent's node as a turn there.
    await vi.waitFor(() => expect(sends).toHaveLength(1))
    expect(sends[0]).toMatchObject({ connectionId: 'conn-a', sessionId: 'node-parent', source: 'task-notification' })
    expect(String(sends[0]!.projectPath)).toBe('remote:conn-a:/a/app')

    const read = await runRemoteChildMailboxTool('env-a', 'node-parent', 'session_collab_retrieve', {})
    expect(resultJson(read.reply).messages.map((m: { content: string }) => m.content)).toEqual(['Pushed the branch'])
    expect(resultJson(read.reply).peers[0]).toMatchObject({ sessionId: 'child-b', relation: 'child' })
    read.onResponded!()

    // Parent → child: queued here, the child is woken on its own node.
    const reply = await runRemoteChildMailboxTool('env-a', 'node-parent', 'session_collab_send', { to: 'child-b', content: 'Add tests' })
    expect(resultJson(reply.reply).status).toBe('sent')
    await vi.waitFor(() => expect(sends).toHaveLength(2))
    expect(sends[1]).toMatchObject({ connectionId: 'conn-b', sessionId: 'child-b' })
  })

  it('moves the parent\'s channels here to the session that continues it on its node', async () => {
    seedRemoteFamily()
    collaborationWakeQueue(state.sessionHost as SessionManager)
    setRemoteCollaborationPort({ ...fakePort(), getSession: async () => ({ status: 'idle', pendingInteraction: null }) })

    const created = await continueRemoteChild('conn-a', 'node-parent', async (launch) => {
      // A parent is no child: its successor gets no parent link or prompt.
      expect(launch).toEqual({})
      return { sessionId: 'node-parent-2' }
    })
    expect(created.sessionId).toBe('node-parent-2')
    expect(remoteCollabTarget('node-parent-2')).toEqual({ environmentId: 'env-a', label: 'Node A', projectPath: '/a/app' })
    const row = state.db!.prepare(`
      SELECT s.is_hidden, p.hidden_at FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = 'node-parent-2'
    `).get() as { is_hidden: number; hidden_at: string | null }
    expect(row.is_hidden).toBe(1)
    expect(row.hidden_at).not.toBeNull()

    await runRemoteChildMailboxTool('env-b', 'child-b', 'session_collab_send', { content: 'Done' })
    await vi.waitFor(() => expect(sends).toHaveLength(1))
    expect(sends[0]).toMatchObject({ connectionId: 'conn-a', sessionId: 'node-parent-2' })
    const read = await runRemoteChildMailboxTool('env-a', 'node-parent-2', 'session_collab_retrieve', {})
    expect(resultJson(read.reply).messages.map((m: { content: string }) => m.content)).toEqual(['Done'])
  })

  it('refuses the parent\'s mailbox to any other machine', async () => {
    seedRemoteFamily()
    const forged = await runRemoteChildMailboxTool('env-b', 'node-parent', 'session_collab_retrieve', {})
    expect(forged.reply.isError).toBe(true)
  })
})

describe('a session on a node launching through this desktop', () => {
  const caller = { sessionId: 'node-parent', environmentId: 'env-a', connectionId: 'conn-a', actionId: 'action-1' }
  const host = () => state.sessionHost as SessionManager
  const run = (tool: string, args: Record<string, unknown>, signal?: AbortSignal) =>
    runNodeSessionCollabTool(caller, tool, args, host(), signal)
  const launchOnB = { launches: [{ launchId: 'l1', agentId: 'claude-base', environment: 'env-b', summary: 'Build it', title: 'Builder' }] }
  const grants = () => state.db!.prepare('SELECT config_json FROM session_collaboration_grants').all() as Array<{ config_json: string }>

  it('confirms on the node session, plans from the node checkout, and starts the child with the node session as parent', async () => {
    collaborationWakeQueue(host())
    const approved = resultJson(await run('session_collab_request', launchOnB))
    expect(approved).toMatchObject({ status: 'approved', launches: [{ launchId: 'l1' }] })
    // The card opened on the node session, named by the Host Action that carries the request.
    expect(confirmCalls).toEqual([expect.objectContaining({ sessionId: 'node-parent', actionId: 'action-1' })])
    const config = JSON.parse(grants()[0]!.config_json)
    expect(config.remoteParent).toEqual({ environmentId: 'env-a', label: 'Node A', projectPath: '/a/app', title: 'Planner' })
    // Repository facts are the parent node's: its origin, and the work there a child will not see.
    expect(config.remote).toMatchObject({
      environmentId: 'env-b', cloneUrl: ORIGIN, projectId: 'pb', baseRef: 'origin/HEAD', unpushedCommits: 2, uncommittedChanges: 2,
    })

    const started = resultJson(await run('session_collab_start', { launchId: 'l1', task: 'Implement export' }))
    expect(started).toMatchObject({ status: 'started', sessionId: 'child-b', environmentId: 'env-b' })
    expect(created[0]).toMatchObject({ environmentId: 'env-b', externalParentSessionId: 'node-parent' })
    expect(sends.at(-1)).toMatchObject({
      connectionId: 'conn-b', sessionId: 'child-b', collaboration: expect.objectContaining({ fromSessionId: 'node-parent', fromEnvironmentId: 'env-a' }),
    })

    // The child's report reaches the parent on its node.
    await runRemoteChildMailboxTool('env-b', 'child-b', 'session_collab_send', { content: 'done' })
    await vi.waitFor(() => expect(sends.at(-1)).toMatchObject({ connectionId: 'conn-a', sessionId: 'node-parent' }))
    const read = await runRemoteChildMailboxTool('env-a', 'node-parent', 'session_collab_retrieve', {})
    expect(resultJson(read.reply).messages.map((m: { content: string }) => m.content)).toEqual(['done'])
  })

  it('creates nothing and opens no card when the mesh refuses', async () => {
    state.meshRefusal = (_caller, targets) => (targets.includes('env-b') ? 'env-b does not offer agent; would accept: none' : null)
    const refused = await run('session_collab_request', launchOnB)
    expect(refused.isError).toBe(true)
    expect(resultJson(refused).message).toMatch(/does not offer agent/)
    expect(confirmCalls).toEqual([])
    expect(grants()).toEqual([])
    // Every forwarded collaboration tool is refused for a caller the mesh does not accept.
    state.meshRefusal = () => 'This desktop has not granted Node A Agent.'
    for (const tool of ['session_collab_list_agents', 'session_collab_start', 'session_collab_detach']) {
      expect((await run(tool, { launchId: 'l1', sessionId: 'x' })).isError).toBe(true)
    }
  })

  it('refuses a launch when the grant is withdrawn while the card is open', async () => {
    confirmAnswer = async (input) => {
      state.meshRefusal = () => 'This desktop has not granted Node A Agent.'
      return { action: 'accept', content: { [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify(input.launches) } }
    }
    expect(resultJson(await run('session_collab_request', launchOnB)).message).toMatch(/not granted Node A Agent/)
    expect(grants()).toEqual([])
  })

  it('withdraws nothing into a grant when the action ends with the card open, even if an accept comes late', async () => {
    let late!: () => void
    confirmAnswer = (input) => new Promise((resolve) => {
      late = () => resolve({ action: 'accept', content: { [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify(input.launches) } })
    })
    const ended = new AbortController()
    const pending = run('session_collab_request', launchOnB, ended.signal)
    await vi.waitFor(() => expect(confirmCalls).toHaveLength(1))
    ended.abort()
    expect(resultJson(await pending).status).toBe('cancelled')
    // The card this desktop waited on is gone: an accept that arrives now settles nothing.
    late()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(grants()).toEqual([])
  })

  it('refuses a parent checkout without an origin remote', async () => {
    parentIdentity = 'gitdir:/a/app/.git'
    expect(resultJson(await run('session_collab_request', launchOnB)).message).toMatch(/no origin remote/)
    expect(grants()).toEqual([])
  })

  it('keeps the unpushed-work check: a node that cannot count unpushed commits is refused', async () => {
    parentGit = { upstream: null, porcelain: '' }
    expect(resultJson(await run('session_collab_request', launchOnB)).message).toMatch(/not pushed yet/)
    expect(grants()).toEqual([])
  })

  it('leaves a launch or link on the caller\'s own node, or one without a machine, to the node', async () => {
    for (const launch of [
      // The node approves launches on itself.
      { launchId: 'l1', agentId: 'claude-base', environment: 'env-a', summary: 's', title: 'There' },
      { launchId: 'l1', agentId: 'claude-base', summary: 's', title: 'Unnamed' },
      { launchId: 'l1', mode: 'link', sessionId: 'x', environment: 'env-a' },
    ]) {
      const reply = await run('session_collab_request', { launches: [launch] })
      expect(reply.isError).toBe(true)
      expect(reply.content[0]!.text).toMatch(/approved there/)
    }
    expect(confirmCalls).toEqual([])
  })

  it('links a session on another machine: the peer\'s mail reaches the node parent', async () => {
    collaborationWakeQueue(host())
    const link = { launches: [{ launchId: 'k1', mode: 'link', sessionId: 'peer-b', environment: 'env-b', summary: 'Review it' }] }
    expect(resultJson(await run('session_collab_request', link))).toMatchObject({ status: 'approved', launches: [{ launchId: 'k1' }] })
    const config = JSON.parse(grants()[0]!.config_json)
    expect(config).toMatchObject({ peerHarnessId: 'claude', remotePeer: { environmentId: 'env-b' }, remoteParent: { environmentId: 'env-a' } })

    expect(resultJson(await run('session_collab_start', { launchId: 'k1' }))).toMatchObject({ status: 'linked', environmentId: 'env-b' })
    expect(remoteCollabTarget('peer-b')).toMatchObject({ environmentId: 'env-b' })
    // The peer's machine sends its mailbox tools here from now on.
    expect(linked).toEqual([expect.objectContaining({ connectionId: 'conn-b', sessionId: 'peer-b', peerSessionId: 'node-parent' })])
    await runRemoteChildMailboxTool('env-b', 'peer-b', 'session_collab_send', { content: 'reviewed' })
    await vi.waitFor(() => expect(sends.at(-1)).toMatchObject({ connectionId: 'conn-a', sessionId: 'node-parent' }))
  })

  it('refuses a harness this desktop did not grant the node, in the list, a launch and a link', async () => {
    state.meshRefusal = (_caller, _targets, harnesses) => (harnesses.includes('claude') ? 'This desktop has not granted Node A Agent for claude.' : null)
    const listed = resultJson(await run('session_collab_list_agents', {})).environments
    expect(listed.every((env: { agents: unknown[] }) => env.agents.length === 0)).toBe(true)
    for (const launch of [
      { launchId: 'l1', agentId: 'claude-base', environment: 'env-desk', summary: 's', title: 'Here' },
      { launchId: 'l1', agentId: 'claude-base', environment: 'env-b', summary: 's', title: 'There' },
      { launchId: 'k1', mode: 'link', sessionId: 'peer-b', environment: 'env-b', summary: 'Review it' },
    ]) {
      expect(resultJson(await run('session_collab_request', { launches: [launch] })).message).toMatch(/Agent for claude/)
    }
    expect(confirmCalls).toEqual([])
    expect(grants()).toEqual([])
  })

  it('lists this desktop with its own agents, and the machines the mesh lets the caller launch on, never the caller itself', async () => {
    const listed = resultJson(await run('session_collab_list_agents', {})).environments
    expect(listed.map((env: { environmentId: string }) => env.environmentId)).toEqual(['env-desk', 'env-b'])
    expect(listed[0]).toMatchObject({ environmentId: 'env-desk', label: 'Mac', agents: [{ id: 'claude-base' }] })
    // The detail of an agent here comes from this desktop's own profile.
    expect(resultJson(await run('session_collab_list_agents', { id: 'claude-base', environment: 'env-desk' })))
      .toMatchObject({ id: 'claude-base', models: [{ id: 'test-model' }], defaultConfig: { permissionMode: 'default' } })
    state.meshRefusal = (_caller, targets) => (targets.includes('env-b') ? 'no' : null)
    expect(resultJson(await run('session_collab_list_agents', {})).environments.map((env: { environmentId: string }) => env.environmentId))
      .toEqual(['env-desk'])
    // Without the caller's `agent` grant here, only this desktop is left out.
    state.meshRefusal = (_caller, targets) => (targets.length === 0 ? 'This desktop has not granted Node A Agent.' : null)
    await expect(nodeSessionAgentEnvironments('env-a')).resolves.toMatchObject([{ environmentId: 'env-b', agents: [{ id: 'claude-base' }] }])
    // A caller the mesh does not accept at all gets a refusal.
    state.meshRefusal = () => 'This desktop has not granted Node A Agent.'
    const refused = await run('session_collab_list_agents', {})
    expect(refused.isError).toBe(true)
    expect(resultJson(refused).message).toMatch(/not granted Node A Agent/)
  })

  describe('on this desktop itself', () => {
    const launchHere = { launches: [{ launchId: 'l1', agentId: 'claude-base', environment: 'env-desk', summary: 'Build it', title: 'Builder' }] }

    beforeEach(() => {
      state.db!.prepare("INSERT INTO projects (id, path) VALUES ('p-desk', '/desk/app')").run()
      state.localProjects = [{ projectId: 'p-desk', path: '/desk/app', name: 'app', extraDirs: [], repoIdentity: `git:${ORIGIN}` }]
    })

    it('approves on the node session, then starts the child here in a fresh worktree with the node session as its parent', async () => {
      const { host: here, createdHere } = creatingHost()
      state.sessionHost = here
      collaborationWakeQueue(here)
      const checked: string[][] = []
      state.meshRefusal = (_caller, targets) => { checked.push([...targets]); return null }

      const approved = resultJson(await runNodeSessionCollabTool(caller, 'session_collab_request', launchHere, here))
      expect(approved).toMatchObject({ status: 'approved', launches: [{ launchId: 'l1' }] })
      // The card on the node session names this desktop and what the child will not see.
      const proposed = (confirmCalls[0]!.launches as Array<{ config: Record<string, unknown> }>)[0]!.config
      expect(proposed.remote).toMatchObject({ environmentId: 'env-desk', label: 'Mac', projectPath: '/desk/app', unpushedCommits: 2, uncommittedChanges: 2 })
      // Only the caller's own grant is checked: this desktop is no mesh target of itself.
      expect(checked.flat()).not.toContain('env-desk')
      const config = JSON.parse(grants()[0]!.config_json)
      expect(config.remote).toBeUndefined()
      expect(config.desktopCheckout).toMatchObject({ environmentId: 'env-desk', cloneUrl: ORIGIN, baseRef: 'origin/HEAD' })
      expect(config.remoteParent).toEqual({ environmentId: 'env-a', label: 'Node A', projectPath: '/a/app', title: 'Planner' })

      const started = resultJson(await runNodeSessionCollabTool(caller, 'session_collab_start', { launchId: 'l1', task: 'Implement export' }, here))
      expect(started).toMatchObject({ status: 'started', mode: 'spawn', reused: false, environmentId: 'env-desk', machine: 'Mac' })
      const childId = started.sessionId as string
      // Never the node's path: this desktop's checkout, fetched, with a grant-owned branch cut from the pushed base.
      expect(state.fetches).toEqual(['/desk/app'])
      expect(state.worktrees).toEqual([{
        folderPath: '/desk/app',
        request: expect.objectContaining({ baseBranch: 'origin/HEAD', mode: 'branch', branchName: expect.stringMatching(/^superone\/builder-/) }),
      }])
      expect(createdHere).toEqual([expect.objectContaining({ id: childId, projectPath: '/desk/app', cwd: '/desk/app-wt' })])
      expect(created).toEqual([])
      expect(remoteCollabTarget(childId)).toBeNull()
      const child = (here.getSession(childId) as unknown as ReturnType<typeof fakeChild>)
      expect(child.turns[0]).toMatchObject({
        content: 'Implement export',
        collaboration: expect.objectContaining({ kind: 'initial_task', fromSessionId: 'node-parent', fromEnvironmentId: 'env-a', fromProjectPath: '/a/app' }),
      })
      // The child's report wakes the parent on its node, which reads it from there.
      expect(resultJson(await sendSessionMessage(childId, { content: 'done' }, here)).status).toBe('sent')
      await vi.waitFor(() => expect(sends.at(-1)).toMatchObject({ connectionId: 'conn-a', sessionId: 'node-parent', source: 'task-notification' }))
      const read = await runRemoteChildMailboxTool('env-a', 'node-parent', 'session_collab_retrieve', {})
      expect(resultJson(read.reply).messages.map((m: { content: string }) => m.content)).toEqual(['done'])

      // A child that stops without reporting wakes the parent on its node too.
      const before = sends.length
      wakeParentOfStoppedChild(here, 'node-parent', childId, 'idle', 'stop-1')
      await vi.waitFor(() => expect(sends.length).toBeGreaterThan(before))
      expect(sends.at(-1)).toMatchObject({ connectionId: 'conn-a', sessionId: 'node-parent', source: 'task-notification' })
    })

    it('links a session of this desktop: its mail wakes the node parent', async () => {
      const { host: here } = creatingHost()
      state.sessionHost = here
      collaborationWakeQueue(here)
      state.db!.prepare("INSERT INTO sessions (id, project_id, title, provider, provider_id) VALUES ('desk-peer', 'p-desk', 'Docs', 'claude', 'claude-base')").run()
      const harnessesChecked: string[] = []
      state.meshRefusal = (_caller, _targets, harnesses) => { harnessesChecked.push(...harnesses); return null }
      const link = { launches: [{ launchId: 'k1', mode: 'link', sessionId: 'desk-peer', environment: 'env-desk', summary: 'Docs' }] }
      expect(resultJson(await runNodeSessionCollabTool(caller, 'session_collab_request', link, here)).status).toBe('approved')
      expect(harnessesChecked).toContain('claude')
      expect(JSON.parse(grants()[0]!.config_json)).toMatchObject({ peerHarnessId: 'claude', remoteParent: { environmentId: 'env-a' } })
      expect(resultJson(await runNodeSessionCollabTool(caller, 'session_collab_start', { launchId: 'k1' }, here)).status).toBe('linked')
      // A local link binds nothing on another machine.
      expect(linked).toEqual([])
      expect(resultJson(await sendSessionMessage('desk-peer', { content: 'docs ready' }, here)).status).toBe('sent')
      await vi.waitFor(() => expect(sends.at(-1)).toMatchObject({ connectionId: 'conn-a', sessionId: 'node-parent', source: 'task-notification' }))
      const read = await runRemoteChildMailboxTool('env-a', 'node-parent', 'session_collab_retrieve', {})
      expect(resultJson(read.reply).messages.map((m: { content: string }) => m.content)).toEqual(['docs ready'])
    })

    it('clones the node checkout\'s origin when this desktop has none', async () => {
      state.localProjects = []
      const { host: here, createdHere } = creatingHost()
      await runNodeSessionCollabTool(caller, 'session_collab_request', launchHere, here)
      expect(JSON.parse(grants()[0]!.config_json).desktopCheckout).toMatchObject({ cloneInto: '~/SuperOne/Projects' })
      expect(resultJson(await runNodeSessionCollabTool(caller, 'session_collab_start', { launchId: 'l1', task: 'Go' }, here)).status).toBe('started')
      expect(state.clones).toEqual([{ remoteUrl: ORIGIN, parentPath: '~/SuperOne/Projects' }])
      // A fresh clone is current: no fetch.
      expect(state.fetches).toEqual([])
      expect(createdHere[0]).toMatchObject({ projectPath: '/desk/SuperOne/Projects/app', cwd: '/desk/SuperOne/Projects/app-wt' })
    })

    it('is refused, with no card and no grant, when this desktop has not granted the node Agent', async () => {
      state.meshRefusal = () => 'This desktop has not granted Node A Agent.'
      const refused = await run('session_collab_request', launchHere)
      expect(refused.isError).toBe(true)
      expect(resultJson(refused).message).toMatch(/not granted Node A Agent/)
      expect(confirmCalls).toEqual([])
      expect(grants()).toEqual([])
    })

    it('re-checks the grant at start: a grant withdrawn after approval starts nothing', async () => {
      const { host: here, createdHere } = creatingHost()
      await runNodeSessionCollabTool(caller, 'session_collab_request', launchHere, here)
      state.meshRefusal = () => 'This desktop has not granted Node A Agent.'
      expect((await runNodeSessionCollabTool(caller, 'session_collab_start', { launchId: 'l1', task: 'Go' }, here)).isError).toBe(true)
      expect(state.worktrees).toEqual([])
      expect(createdHere).toEqual([])
    })
  })

  it('refuses a caller that names a session of this desktop', async () => {
    state.db!.prepare("INSERT INTO projects (id, path) VALUES ('pl', '/local')").run()
    state.db!.prepare("INSERT INTO sessions (id, project_id) VALUES ('node-parent', 'pl')").run()
    expect(resultJson(await run('session_collab_request', launchOnB)).message).toMatch(/session of this desktop/)
  })
})
