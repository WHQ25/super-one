/**
 * A provider confirmation on the desktop session host is a permission the
 * controller answers. The deadline stays paused and claim is refused until then.
 */
import { describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@superone/shared/agent-types'
import { openNodeDatabase } from '@superone/runtime/db'
import { ControlLeaseService } from '@superone/runtime/lease'
import { EventLog, createSqliteHostActionStore } from '@superone/runtime/session'
import type { RemoteControllerRecord } from '../db/db-remote-controlled-sessions'
import { Session } from '../session/session'
import { controlHolderOf } from '../session/session-lease'
import type { SessionBackend } from '../session/types'
import { DesktopSessionHost, type NodeHostSessionManager } from './desktop-session-host'
import { FakeSessionManager, memorySessionEdits, memoryStore } from './node-host-test-fixtures'

vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() } }))
vi.mock('../shell-path', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../shell-path')>()),
  ensureShellPath: async () => {}, isShellPathReady: () => true,
}))

const ENV = 'env-host'
const CLIENT = 'desktop-a'
const SID = 's1'
const MEMBER = 'env-b'
const EXEC = 'exec-b'

describe('desktop provider confirmation', () => {
  function hosted(repoIdentity?: (projectPath: string) => string | null, permissionMode?: 'bypassPermissions') {
    let emit: (event: AgentEvent) => void = () => {}
    const backend = {
      kind: 'claude',
      start: vi.fn(async () => {}),
      send: vi.fn(async () => {}),
      onEvent: (listener: (event: AgentEvent) => void) => { emit = listener; return () => {} },
      onProviderSessionId: () => () => {},
      onPermissionModeApplied: () => () => {},
      getPendingInteractions: () => [],
      respondToPermission: () => false,
    }
    const session = new Session({
      id: SID, projectPath: '/b/project', cwd: '/b/project',
      providerId: 'claude', harnessId: 'claude', providerConfig: {}, ...(permissionMode ? { permissionMode } : {}),
      backend: backend as unknown as SessionBackend,
    })
    emit({ type: 'status_change', status: 'streaming' })

    const db = openNodeDatabase(':memory:')
    const leases = new ControlLeaseService(db)
    session.lease.bind({ environmentId: ENV, leases })
    const projects = [{ projectId: 'p1', path: '/b/project', name: 'project' }]
    const store = memoryStore(() => projects as never)
    store.createRow({ sessionId: SID, projectPath: '/b/project', cwd: '/b/project' })
    store.setController(SID, { clientSessionId: CLIENT } as RemoteControllerRecord, 'claude-base')
    const manager = {
      getSession: (id: string) => (id === SID ? session : null),
      onSession: () => () => {},
    } as unknown as NodeHostSessionManager
    const hostActions = createSqliteHostActionStore(db)
    const host = new DesktopSessionHost({
      environmentId: ENV,
      sessions: manager,
      rows: store.all,
      edits: memorySessionEdits(store, new FakeSessionManager()),
      leases,
      events: new EventLog(db, ENV),
      hostActions,
      projectPath: () => '/b/project',
      controllerLabel: () => null,
      controllerActive: () => true,
      controlHolder: (lease) => controlHolderOf(lease, ENV),
      mesh: {
        sessionHostId: ENV,
        enabled: () => true,
        resolve: () => ({ clientSessionId: EXEC, providerDirectory: `download/${MEMBER}`, tag: MEMBER }),
        members: () => [{ id: MEMBER, offers: ['agent'], grantsCaller: ['agent'] }],
      },
      ...(repoIdentity ? { repoIdentity } : {}),
    })
    return { host, hostActions, leases }
  }

  async function confirming() {
    const { host, hostActions, leases } = hosted()
    const wait = host.requestHostAction({
      sessionId: SID,
      toolName: 'files_read',
      args: { environmentId: MEMBER, path: 'notes.txt' },
    })
    wait.catch(() => undefined)
    const action = hostActions.listOutstanding(EXEC)[0]!
    expect(action).toBeTruthy()
    expect(hostActions.listOutstanding(CLIENT)).toHaveLength(0)

    const raised = host.raiseHostActionConfirmation({
      actionId: action.actionId,
      callerClientSessionId: EXEC,
      question: 'Allow this device to read the file?',
    })
    let pending = host.get(SID)?.pendingInteraction
    for (let i = 0; i < 20 && !pending; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      pending = host.get(SID)?.pendingInteraction
    }
    return { host, hostActions, leases, action, raised, pending }
  }

  it('is a session permission the controller answers after the deadline', async () => {
    const { host, hostActions, leases, action, raised, pending } = await confirming()
    expect(pending?.kind).toBe('permission')
    expect(pending?.requestKind).toBe('mesh_confirmation')
    expect(pending?.message).toBe('Allow this device to read the file?')

    hostActions.reconcileExpired(Date.now() + 60_000)
    expect(hostActions.get(action.actionId)?.state).toBe('pending')
    expect(() => host.claimHostAction({
      actionId: action.actionId,
      expectedVersion: hostActions.get(action.actionId)!.version,
      controllerClientSessionId: EXEC,
    })).toThrow(/confirmation pending/)

    const lease = leases.acquire({ resource: { environmentId: ENV, sessionId: SID }, holderClientId: CLIENT })
    host.respondPermission({
      sessionId: SID,
      interactionId: pending!.interactionId,
      decision: 'allow',
      client: { clientSessionId: CLIENT },
      leaseId: lease.leaseId,
      generation: lease.generation,
    })
    await expect(raised).resolves.toEqual({ approved: true })
    expect(host.get(SID)?.pendingInteraction).toBeNull()

    const claimed = host.claimHostAction({
      actionId: action.actionId,
      expectedVersion: hostActions.get(action.actionId)!.version,
      controllerClientSessionId: EXEC,
    })
    expect(claimed.claimToken).toBeTruthy()
    host.dispose()
  })

  it('tells the member that claims a terminal call which repository the session\'s project is', async () => {
    const identity = 'git' + ':https://github.com/WHQ25/super-one'
    const { host, hostActions } = hosted((path) => (path === '/b/project' ? identity : null))
    host.requestHostAction({ sessionId: SID, toolName: 'terminal_tabs', args: { environmentId: MEMBER, action: 'run', command: 'uname -s' } }).catch(() => undefined)
    const action = hostActions.listOutstanding(EXEC)[0]!
    const claimed = host.claimHostAction({ actionId: action.actionId, expectedVersion: action.version, controllerClientSessionId: EXEC })
    expect(claimed.sessionRepoIdentity).toBe(identity)
    host.dispose()
  })

  it('decides a member\'s routed attach with the terminal prompt, as one of its own', async () => {
    const { host, hostActions, leases } = hosted()
    host.requestHostAction({ sessionId: SID, toolName: 'terminal_tabs', args: { environmentId: MEMBER, action: 'attach', tab: 't1' } }).catch(() => undefined)
    const action = hostActions.listOutstanding(EXEC)[0]!
    const raised = host.raiseHostActionConfirmation({
      actionId: action.actionId,
      callerClientSessionId: EXEC,
      question: 'On studio: Let the agent interact with `bun run dev` running in tab “dev”?',
      terminal: { action: 'attach', command: 'bun run dev', cwd: '/Users/me/app', host: 'studio' },
    })
    const pending = await vi.waitFor(() => {
      const interaction = host.get(SID)?.pendingInteraction
      if (!interaction) throw new Error('no prompt')
      return interaction
    })
    expect(pending).toMatchObject({ requestKind: 'terminal_command_confirm', allowAlwaysAllow: true })
    expect(pending.input).toMatchObject({ action: 'attach', command: 'bun run dev', cwd: '/Users/me/app', host: 'studio' })
    const lease = leases.acquire({ resource: { environmentId: ENV, sessionId: SID }, holderClientId: CLIENT })
    host.respondPermission({ sessionId: SID, interactionId: pending.interactionId, decision: 'allow', client: { clientSessionId: CLIENT }, leaseId: lease.leaseId, generation: lease.generation })
    await expect(raised).resolves.toEqual({ approved: true })
    host.dispose()
  })

  it('answers a member asking back about a run the harness already decided, without a prompt', async () => {
    const { setTerminalToolDeps } = await import('../mcp/superone-mcp-server')
    setTerminalToolDeps({ manager: {} as never, rules: { isPreapproved: () => false, remember: () => {} } } as never)
    const { host, hostActions } = hosted()
    host.requestHostAction({ sessionId: SID, toolName: 'terminal_tabs', args: { environmentId: MEMBER, action: 'run', command: 'bun run dev' } }).catch(() => undefined)
    const action = hostActions.listOutstanding(EXEC)[0]!
    await expect(host.raiseHostActionConfirmation({
      actionId: action.actionId,
      callerClientSessionId: EXEC,
      question: 'On studio: Run `bun run dev`?',
      terminal: { action: 'run', command: 'bun run dev', cwd: '/Users/me/app' },
    })).resolves.toEqual({ approved: true })
    expect(host.get(SID)?.pendingInteraction ?? null).toBeNull()
    setTerminalToolDeps(null)
    host.dispose()
  })

  it('runs a member\'s routed attach without asking in a mode where the harness asks about none', async () => {
    const { host, hostActions } = hosted(undefined, 'bypassPermissions')
    host.requestHostAction({ sessionId: SID, toolName: 'terminal_tabs', args: { environmentId: MEMBER, action: 'attach', tab: 't1' } }).catch(() => undefined)
    const action = hostActions.listOutstanding(EXEC)[0]!
    await expect(host.raiseHostActionConfirmation({
      actionId: action.actionId,
      callerClientSessionId: EXEC,
      question: 'On studio: Let the agent interact with `bun run dev`?',
      terminal: { action: 'attach', command: 'bun run dev', cwd: '/Users/me/app' },
    })).resolves.toEqual({ approved: true })
    expect(host.get(SID)?.pendingInteraction ?? null).toBeNull()
    host.dispose()
  })

  it('is withdrawn when the member that asked disconnects', async () => {
    const { host, raised } = await confirming()
    host.forgetHostActionConsumer(EXEC)
    await expect(raised).resolves.toEqual({ approved: false })
    await vi.waitFor(() => expect(host.get(SID)?.pendingInteraction).toBeNull())
    host.dispose()
  })
})
