/**
 * terminal_* on a node: the shared handlers over NodeTerminalManager, with the
 * terminal prompt on the session's own permission path.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TerminalEvent } from '@superone/shared/agent-types'
import type { TerminalCommandConfirmRequest, TerminalCommandDecision } from '@superone/runtime/terminal/command-gate'
import { clearSessionTerminalCommandRulesForTests } from '@superone/runtime/terminal/session-rules'
import { openNodeDatabase } from '../db/database'
import { ControlLeaseService } from '../session/control-lease'
import { EventLog } from '../session/event-log'
import { SessionRuntime, type TurnRunner } from '../session/session-runtime'
import { createNodeTerminalTools, type NodeTerminalTools, type NodeTerminalToolsDeps } from './agent-tools'
import { routedTerminalOwner, runRoutedTerminalTool } from '@superone/runtime/terminal/routed'
import { ALL_AUTH_SCOPES } from '@superone/shared/environment'
import { generateEd25519KeyPair } from '@superone/runtime/crypto/crypto-util'
import { addMeshMember, createMesh, meshRpcPort } from '@superone/runtime/mesh'
import { dispatchRpc } from '@superone/runtime/server/rpc-dispatch'
import type { RpcContext } from '@superone/runtime/server/rpc-context'
import { NodeTerminalManager, type NodeTerminalManagerOptions } from './manager'

const SHELL = basename(process.env.SHELL || '/bin/bash')
const dirs: string[] = []

afterEach(() => {
  clearSessionTerminalCommandRulesForTests()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/**
 * A PTY whose "shell" launches whatever line is typed: the first word becomes
 * the foreground process until the test sends it back to the prompt.
 */
function fakePtys() {
  const ptys: Array<{ process: string; writes: string[]; emitData(d: string): void; backToShell(): void }> = []
  const spawn = ((shell: string) => {
    let dataCb: (d: string) => void = () => {}
    const pty = {
      process: basename(shell),
      writes: [] as string[],
      write(d: string) {
        pty.writes.push(d)
        // A real tty echoes typed input, which is what resets idle detection.
        dataCb(d.replace(/\r$/, '\r\n'))
        if (d.endsWith('\r') && pty.process === SHELL) {
          const word = d.trim().split(' ')[0]
          if (word) pty.process = word
        }
      },
      resize() {},
      onData(cb: (d: string) => void) { dataCb = cb },
      onExit() {},
      kill() {},
      emitData(d: string) { dataCb(d) },
      backToShell() { pty.process = SHELL },
    }
    ptys.push(pty)
    // A login shell draws its prompt right after spawn.
    setTimeout(() => dataCb('$ '), 0)
    return pty
  }) as unknown as NonNullable<NodeTerminalManagerOptions['spawn']>
  return { ptys, spawn }
}

/** The fields these tests read from terminal tool replies. */
interface TerminalReply {
  status: string
  reason: string
  tab: string
  control: string
  foreground: string
  screen: string[]
  stepsExecuted: number
  met: boolean
  meta: { openedBy: string; control: string }
  closed: string[]
  skipped: unknown[]
}

function parse(reply: { content: Array<{ text: string }> }): TerminalReply {
  return JSON.parse(reply.content[0]!.text)
}

function setup(opts: {
  harnessId?: string
  confirm?: (request: TerminalCommandConfirmRequest) => Promise<TerminalCommandDecision>
  routeToMember?: NodeTerminalToolsDeps['routeToMember']
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sroe-agent-terminal-'))
  dirs.push(dir)
  const db = openNodeDatabase(join(dir, 'state.db'))
  const { ptys, spawn } = fakePtys()
  const terminals = new NodeTerminalManager(db, { spawn, control: { pollMs: 20, startGraceMs: 200, idleMs: 50 } })
  const events: TerminalEvent[] = []
  terminals.onEvent((event) => events.push(event))
  const confirm = vi.fn(opts.confirm ?? (async () => ({ action: 'accept', remember: null }) as TerminalCommandDecision))
  const tools = createNodeTerminalTools({
    terminals,
    db,
    syncRoot: join(dir, 'sync'),
    hostEnvironmentId: 'env-node',
    session: (sessionId) => (sessionId.startsWith('s') ? { projectId: 'p1', cwd: dir, harnessId: opts.harnessId ?? 'claude' } : null),
    projectPath: () => dir,
    confirm: (_sessionId, request) => confirm(request),
    ...(opts.routeToMember ? { routeToMember: opts.routeToMember } : {}),
  })
  const run = (sessionId: string, command: string, extra: Record<string, unknown> = {}) =>
    tools.call(sessionId, 'terminal_tabs', { action: 'run', command, yieldMs: 250, ...extra })
  return { dir, db, ptys, terminals, events, confirm, tools, run }
}

describe('node terminal_* tools', () => {
  it('runs a command in a node PTY and reports the rendered screen and control', async () => {
    const { ptys, terminals, events, tools, run, db } = setup()
    const result = parse(await run('s1', 'devserver --port 3000'))

    expect(result.status).toBe('ok')
    expect(result.control).toBe('me')
    expect(result.foreground).toBe('devserver')
    expect(result.screen.join('\n')).toContain('devserver --port 3000')
    expect(ptys[0]!.writes).toEqual(['devserver --port 3000\r'])

    // The tab reaches the controller's list as an agent tab of that session.
    const item = terminals.list().find((t) => t.terminalId === result.tab)
    expect(item?.agentSessionId).toBe('s1')
    expect(item?.agentControl?.command).toBe('devserver --port 3000')
    expect(events.some((e) => e.type === 'terminal_created' && e.item.agentSessionId === 's1')).toBe(true)
    expect(events.some((e) => e.type === 'terminal_control_changed' && e.reason === 'granted')).toBe(true)

    const list = (await tools.call('s1', 'terminal_tabs', { action: 'list' })).content[0]!.text
    expect(list).toContain(result.tab)
    expect(list).toContain('agent')
    // Another session never sees this session's agent tab.
    expect((await tools.call('s2', 'terminal_tabs', { action: 'list' })).content[0]!.text).not.toContain(result.tab)

    terminals.killAll()
    db.close()
  })

  it('rejects input once the approved command has returned to the shell', async () => {
    const { ptys, terminals, events, tools, run, db } = setup()
    const { tab } = parse(await run('s1', 'repl'))
    ptys[0]!.backToShell()

    const act = parse(await tools.call('s1', 'terminal_act', { tab, actions: [{ type: 'type', text: 'rm -rf /' }] }))
    expect(act.status).toBe('rejected')
    expect(act.reason).toBe('command_exited')
    expect(ptys[0]!.writes).toEqual(['repl\r'])
    expect(events.some((e) => e.type === 'terminal_control_changed' && e.control === null && e.reason === 'command_exited')).toBe(true)

    terminals.killAll()
    db.close()
  })

  it('types into the running command and waits for output on the rendered screen', async () => {
    const { ptys, terminals, tools, run, db } = setup()
    const { tab } = parse(await run('s1', 'repl'))

    const act = parse(await tools.call('s1', 'terminal_act', { tab, actions: [{ type: 'type', text: 'print(1)' }, { type: 'key', key: 'enter' }] }))
    expect(act.status).toBe('ok')
    expect(act.stepsExecuted).toBe(2)
    expect(ptys[0]!.writes.slice(1)).toEqual(['print(1)\r', '\r'])

    setTimeout(() => ptys[0]!.emitData('\x1b[32mready on :3000\x1b[0m\r\n'), 50)
    const waited = parse(await tools.call('s1', 'terminal_wait_for', { tab, text: 'ready on :3000', timeoutMs: 5_000 }))
    expect(waited.status).toBe('ok')
    expect(waited.met).toBe(true)
    // Rendered text, not raw ANSI.
    expect(waited.screen.join('\n')).toContain('ready on :3000')
    expect(waited.screen.join('\n')).not.toContain('\x1b')

    const timedOut = parse(await tools.call('s1', 'terminal_wait_for', { tab, text: 'never printed', timeoutMs: 150 }))
    expect(timedOut.status).toBe('timeout')

    const snapshot = parse(await tools.call('s1', 'terminal_snapshot', { tab, include: ['screen', 'meta'] }))
    expect(snapshot.meta.openedBy).toBe('agent')
    expect(snapshot.meta.control).toBe('me')

    terminals.killAll()
    db.close()
  })

  it('closes its own tab freely and asks before closing a user tab', async () => {
    const decisions: TerminalCommandDecision[] = [{ action: 'decline', reason: 'keep it' }, { action: 'accept', remember: null }]
    const { dir, terminals, confirm, tools, run, db } = setup({ confirm: async () => decisions.shift()! })
    const mine = parse(await run('s1', 'devserver')).tab as string
    const userTab = terminals.create({ cwd: dir, title: 'user shell' }).terminalId

    // A user tab is listed but not readable without attach.
    const read = await tools.call('s1', 'terminal_snapshot', { tab: userTab })
    expect(read.isError).toBe(true)
    expect(read.content[0]!.text).toContain('belongs to the user')

    const closedMine = parse(await tools.call('s1', 'terminal_tabs', { action: 'close', tab: mine }))
    expect(closedMine.closed).toEqual([mine])
    expect(confirm).not.toHaveBeenCalled()

    const declined = parse(await tools.call('s1', 'terminal_tabs', { action: 'close', tab: userTab }))
    expect(declined.status).toBe('rejected')
    expect(declined.skipped).toEqual([{ tab: userTab, reason: 'keep it' }])
    expect(confirm.mock.calls[0]![0]).toMatchObject({ action: 'close', allowAlwaysAllow: false })
    expect(terminals.get(userTab)).not.toBeNull()

    const accepted = parse(await tools.call('s1', 'terminal_tabs', { action: 'close', tab: userTab }))
    expect(accepted.closed).toEqual([userTab])
    expect(terminals.get(userTab)).toBeNull()

    terminals.killAll()
    db.close()
  })

  it('asks in the executor for a harness without a permission hook, and remembers the project rule', async () => {
    const decisions: TerminalCommandDecision[] = [{ action: 'decline', reason: 'not now' }, { action: 'accept', remember: 'project' }]
    const { dir, ptys, terminals, confirm, tools, run, db } = setup({ harnessId: 'cursor', confirm: async () => decisions.shift()! })

    const refused = parse(await run('s1', 'bun run dev'))
    expect(refused.status).toBe('rejected')
    expect(refused.reason).toBe('not now')
    expect(ptys).toHaveLength(0)
    expect(confirm.mock.calls[0]![0]).toMatchObject({ action: 'run', command: 'bun run dev', cwd: dir, allowAlwaysAllow: true })
    expect(typeof confirm.mock.calls[0]![0].rule).toBe('string')

    expect(parse(await run('s1', 'bun run dev')).status).toBe('ok')
    expect(confirm).toHaveBeenCalledTimes(2)
    const rows = db.prepare('SELECT project_key, pattern FROM terminal_command_rules').all() as Array<{ project_key: string; pattern: string }>
    expect(rows).toHaveLength(1)
    expect(rows[0]!.project_key).toBe(dir)

    // The stored rule answers the next run, for any session of the project and through the harness gate.
    expect(parse(await run('s2', 'bun run dev --host')).status).toBe('ok')
    expect(await tools.gate({ sessionId: 's2', args: { action: 'run', command: 'bun run dev' }, signal: new AbortController().signal })).toEqual({ status: 'allowed' })
    expect(confirm).toHaveBeenCalledTimes(2)

    terminals.killAll()
    db.close()
  })

  it('leaves the command to the harness layer when the harness reviews it', async () => {
    const { confirm, terminals, run, db } = setup({ harnessId: 'claude' })
    expect(parse(await run('s1', 'bun run dev')).status).toBe('ok')
    expect(confirm).not.toHaveBeenCalled()
    terminals.killAll()
    db.close()
  })

  it('refuses a call naming another mesh member instead of running it on this node', async () => {
    // An executor-approved harness: the refusal comes before any approval prompt.
    const { ptys, terminals, tools, run, confirm, db } = setup({ harnessId: 'cursor' })
    const reply = await run('s1', 'uname -s', { environmentId: 'env-desktop' })
    expect(reply.isError).toBe(true)
    expect(reply.content[0]!.text).toContain('cannot reach environment env-desktop')
    expect(ptys).toHaveLength(0)
    expect(confirm).not.toHaveBeenCalled()
    const listed = await tools.call('s1', 'terminal_tabs', { action: 'list', environmentId: 'env-desktop' })
    expect(listed.isError).toBe(true)
    expect(await tools.gate({ sessionId: 's1', args: { action: 'run', command: 'uname -s', environmentId: 'env-desktop' }, signal: new AbortController().signal })).toEqual({ status: 'allowed' })

    // This node's own id and `localhost` stay here.
    expect(parse(await run('s1', 'echo here', { environmentId: 'env-node' })).status).toBe('ok')
    expect((await tools.call('s1', 'terminal_tabs', { action: 'list', environmentId: 'localhost' })).isError).toBeFalsy()
    terminals.killAll()
    db.close()
  })

  it('sends a call naming another mesh member there while the mesh routes it, and runs nothing here', async () => {
    const routed = { content: [{ type: 'text' as const, text: 'ran on env-desktop' }] }
    const routeToMember = vi.fn(() => Promise.resolve(routed))
    const { ptys, terminals, tools, run, confirm, db } = setup({ harnessId: 'cursor', routeToMember })
    expect(await run('s1', 'uname -s', { environmentId: 'env-desktop' })).toBe(routed)
    expect(routeToMember).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', toolName: 'terminal_tabs', args: expect.objectContaining({ environmentId: 'env-desktop' }) }))
    expect(ptys).toHaveLength(0)
    expect(confirm).not.toHaveBeenCalled()

    // No route (mesh off): the refusal stands.
    routeToMember.mockReturnValueOnce(null as never)
    expect((await tools.call('s1', 'terminal_tabs', { action: 'list', environmentId: 'env-desktop' })).content[0]!.text).toContain('cannot reach environment')
    terminals.killAll()
    db.close()
  })

  it('runs a routed call on this host only after the caller\'s session host approves, with saved rules ignored', async () => {
    // A local session approves `uname -s` for this folder with "always allow".
    const allowAlways = vi.fn(async () => ({ action: 'accept', remember: 'project' }) as TerminalCommandDecision)
    const { dir, ptys, terminals, tools, run, db } = setup({ harnessId: 'cursor', confirm: allowAlways })
    expect(parse(await run('s1', 'uname -s')).status).toBe('ok')
    expect(ptys).toHaveLength(1)
    const manager = terminals.toolHost()
    const caller = { member: 'env-desktop', sessionId: 'remote-s1' }
    const decline = vi.fn(async () => ({ action: 'decline' }) as TerminalCommandDecision)

    // The saved rule does not pre-approve a routed caller in the same folder.
    const denied = await runRoutedTerminalTool({ manager, toolName: 'terminal_tabs', args: { action: 'run', command: 'uname -s', environmentId: 'env-node' }, caller, homeDir: dir, confirm: decline })
    expect(decline).toHaveBeenCalledTimes(1)
    expect(JSON.parse(denied.content[0]!.text).status).not.toBe('ok')
    expect(ptys).toHaveLength(1)

    const approve = vi.fn(async () => ({ action: 'accept', remember: null }) as TerminalCommandDecision)
    const ran = parse(await runRoutedTerminalTool({ manager, toolName: 'terminal_tabs', args: { action: 'run', command: 'uname -s', yieldMs: 250 }, caller, homeDir: dir, confirm: approve }))
    expect(ran.status).toBe('ok')
    expect(ptys[1]!.writes).toEqual(['uname -s\r'])
    expect(terminals.list().find((t) => t.terminalId === ran.tab)?.agentSessionId).toBe(routedTerminalOwner('env-desktop', 'remote-s1'))

    // Asked again for the same command: nothing was remembered for routed callers.
    await runRoutedTerminalTool({ manager, toolName: 'terminal_tabs', args: { action: 'run', command: 'uname -s', yieldMs: 250 }, caller, homeDir: dir, confirm: approve })
    expect(approve).toHaveBeenCalledTimes(2)
    // Another member's routed session, and this node's own sessions, do not see the tab.
    const other = await runRoutedTerminalTool({ manager, toolName: 'terminal_tabs', args: { action: 'list' }, caller: { member: 'env-studio', sessionId: 'remote-s1' }, homeDir: dir, confirm: allowAlways })
    expect(other.content[0]!.text).not.toContain(ran.tab)
    expect((await tools.call('s1', 'terminal_tabs', { action: 'list' })).content[0]!.text).not.toContain(ran.tab)
    terminals.killAll()
    db.close()
  })

  it('reports a session without a project instead of opening a tab', async () => {
    const { tools, db } = setup()
    const reply = await tools.call('unknown', 'terminal_tabs', { action: 'list' })
    expect(reply.isError).toBe(true)
    expect(reply.content[0]!.text).toContain('No project is open')
    db.close()
  })
})

describe('terminal command approval on the node permission path', () => {
  /** A harness that asks the host about one `terminal_tabs` call per turn. */
  function askingRunner(command: string, seen: string[]): TurnRunner {
    return async ({ onInputAccepted, onPermission }) => {
      onInputAccepted?.()
      const decision = await onPermission!({
        interactionId: `tool-${seen.length}`,
        kind: 'permission',
        toolName: 'mcp__superone__terminal_tabs',
        input: { action: 'run', command },
        createdAt: Date.now(),
      })
      seen.push(decision)
      return { finalText: decision, providerResume: null }
    }
  }

  function boot(runner: TurnRunner) {
    const dir = mkdtempSync(join(tmpdir(), 'sroe-terminal-gate-'))
    dirs.push(dir)
    const db = openNodeDatabase(join(dir, 'state.db'))
    const envId = 'env-terminal'
    const events = new EventLog(db, envId)
    const leases = new ControlLeaseService(db)
    const terminals = new NodeTerminalManager(db, { spawn: fakePtys().spawn })
    let runtime: SessionRuntime | null = null
    const tools: NodeTerminalTools = createNodeTerminalTools({
      terminals,
      db,
      syncRoot: join(dir, 'sync'),
      hostEnvironmentId: envId,
      session: (sessionId) => runtime?.get(sessionId) ?? null,
      projectPath: () => dir,
      confirm: (sessionId, request) => runtime!.requestTerminalCommandConfirm(sessionId, request),
    })
    runtime = new SessionRuntime(db, events, leases, envId, runner, { terminalTabsGate: tools.gate })
    const session = runtime.create({ projectId: 'proj-1', harnessId: 'claude' })
    const lease = leases.acquire({ resource: { environmentId: envId, sessionId: session.sessionId }, holderClientId: 'client-1', ttlMs: 60_000 })
    const control = { client: { clientSessionId: 'client-1' }, leaseId: lease.leaseId, generation: lease.generation }
    return { db, runtime, events, session, control }
  }

  async function pending(runtime: SessionRuntime, sessionId: string) {
    return vi.waitFor(() => {
      const interaction = runtime.get(sessionId)?.pendingInteraction
      if (!interaction) throw new Error('no pending interaction')
      return interaction
    })
  }

  async function idle(runtime: SessionRuntime, sessionId: string) {
    await vi.waitFor(() => expect(runtime.get(sessionId)?.status).not.toBe('streaming'))
  }

  it('answers a harness request with the terminal prompt and remembers the session rule', async () => {
    const seen: string[] = []
    const { db, runtime, events, session, control } = boot(askingRunner('bun run dev', seen))
    const sessionId = session.sessionId

    runtime.send({ sessionId, text: 'start the server', ...control })
    const interaction = await pending(runtime, sessionId)
    expect(interaction.requestKind).toBe('terminal_command_confirm')
    expect(interaction.toolName).toBe('mcp__superone__terminal_tabs')
    expect(interaction.input).toMatchObject({ action: 'run', command: 'bun run dev' })
    expect(typeof interaction.input?.rule).toBe('string')
    expect(interaction.allowAlwaysAllow).toBe(true)

    runtime.respondPermission({ sessionId, interactionId: interaction.interactionId, decision: 'allow', formAnswers: { scope: 'session' }, ...control })
    await idle(runtime, sessionId)
    expect(seen).toEqual(['allow'])
    // A terminal command is granted by its rule, never by remembering the tool name.
    expect(runtime.get(sessionId)?.alwaysAllowedTools).toEqual([])
    expect(db.prepare('SELECT COUNT(*) AS n FROM terminal_command_rules').get()).toEqual({ n: 0 })

    // The session rule now answers the same command without a prompt.
    runtime.send({ sessionId, text: 'again', ...control })
    await vi.waitFor(() => expect(seen).toEqual(['allow', 'allow']))
    await idle(runtime, sessionId)
    const requested = events.listAfter('0').filter((e) => e.aggregateId === sessionId && e.eventType === 'session.permission_requested')
    expect(requested).toHaveLength(1)

    await runtime.dispose()
    db.close()
  })

  it('denies when the user declines, and settles once when the turn is interrupted', async () => {
    const seen: string[] = []
    const { db, runtime, events, session, control } = boot(askingRunner('rm -rf build', seen))
    const sessionId = session.sessionId

    runtime.send({ sessionId, text: 'clean', ...control })
    const first = await pending(runtime, sessionId)
    runtime.respondPermission({ sessionId, interactionId: first.interactionId, decision: 'deny', ...control })
    await idle(runtime, sessionId)
    expect(seen).toEqual(['deny'])

    runtime.send({ sessionId, text: 'clean again', ...control })
    const second = await pending(runtime, sessionId)
    await runtime.interrupt(sessionId, control.client, control.leaseId, control.generation)
    await vi.waitFor(() => expect(runtime.get(sessionId)?.pendingInteraction).toBeNull())
    expect(() => runtime.respondPermission({ sessionId, interactionId: second.interactionId, decision: 'allow', ...control })).toThrow()
    const types = events.listAfter('0').filter((e) => e.aggregateId === sessionId).map((e) => e.eventType)
    expect(types.filter((t) => t === 'session.permission_aborted')).toHaveLength(1)

    await runtime.dispose()
    db.close()
  })
})

describe('a routed terminal command a member asks this session host about', () => {
  /** A node session host whose turn stays open; members env-mac and env-studio run its terminal calls. */
  function boot(harnessId = 'claude', opts: { noProject?: boolean } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'sroe-routed-gate-'))
    dirs.push(dir)
    const db = openNodeDatabase(join(dir, 'state.db'))
    const envId = 'env-node'
    const events = new EventLog(db, envId)
    const leases = new ControlLeaseService(db)
    const terminals = new NodeTerminalManager(db, { spawn: fakePtys().spawn })
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const localAsks: string[] = []
    let runtime: SessionRuntime | null = null
    const tools: NodeTerminalTools = createNodeTerminalTools({
      terminals,
      db,
      syncRoot: join(dir, 'sync'),
      hostEnvironmentId: envId,
      session: (sessionId) => runtime?.get(sessionId) ?? null,
      projectPath: () => (opts.noProject ? null : dir),
      confirm: (sessionId, request) => runtime!.requestTerminalCommandConfirm(sessionId, request),
    })
    const runner: TurnRunner = async ({ onInputAccepted, signal }) => {
      onInputAccepted?.()
      await Promise.race([held, new Promise<void>((_, rej) => signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true }))])
      return { finalText: 'done', providerResume: null }
    }
    runtime = new SessionRuntime(db, events, leases, envId, runner, {
      terminalTabsGate: tools.gate,
      routedTerminalGate: tools.routedGate,
      meshTargets: {
        sessionHostId: envId,
        resolve: (member) => ({ clientSessionId: `exec-${member}`, providerDirectory: `terminal/${member}`, tag: member }),
        members: () => ['env-mac', 'env-studio'].map((id) => ({ id, offers: ['agent'], grantsCaller: ['agent'] })),
      },
    })
    const session = runtime.create({ projectId: 'proj-1', harnessId })
    const sessionId = session.sessionId
    const lease = leases.acquire({ resource: { environmentId: envId, sessionId }, holderClientId: 'client-1', ttlMs: 60_000 })
    const control = { client: { clientSessionId: 'client-1' }, leaseId: lease.leaseId, generation: lease.generation }
    const rt = runtime

    async function start(permissionMode?: string) {
      rt.send({ sessionId, text: 'go', ...control, ...(permissionMode ? { permissionMode } : {}) })
      await vi.waitFor(() => expect(rt.get(sessionId)?.status).toBe('streaming'))
    }
    /** The member claims the routed action and asks, as a member of this build does. */
    async function ask(member: string, command: string, opts: { structured?: boolean; action?: 'run' | 'attach' } = {}) {
      const action = opts.action ?? 'run'
      rt.requestHostAction({ sessionId, toolName: 'terminal_tabs', toolGroup: 'superone', args: { environmentId: member, action, command } }).catch(() => undefined)
      const claimed = await vi.waitFor(() => {
        const found = rt.listOutstandingHostActions(`exec-${member}`).at(-1)
        if (!found) throw new Error('no action')
        return found
      })
      return rt.raiseHostActionConfirmation({
        actionId: claimed.actionId,
        callerClientSessionId: `exec-${member}`,
        question: `On ${member}: Run \`${command}\` in a terminal tab (/Users/me/super-one)?`,
        ...(opts.structured === false ? {} : { terminal: { action, command, cwd: '/Users/me/super-one' } }),
      })
    }
    /** The harness asks this host about a routed `run` (its permission layer did not clear it). */
    const gate = (member: string, command: string) =>
      tools.gate({ sessionId, args: { environmentId: member, action: 'run', command }, signal: new AbortController().signal })
    async function prompt() {
      return vi.waitFor(() => {
        const interaction = rt.get(sessionId)?.pendingInteraction
        if (!interaction) throw new Error('no pending interaction')
        return interaction
      })
    }
    const answer = (interactionId: string, decision: 'allow' | 'deny', scope?: 'session' | 'project') =>
      rt.respondPermission({ sessionId, interactionId, decision, ...(scope ? { formAnswers: { scope } } : {}), ...control })
    const asked = () => events.listAfter('0').filter((e) => e.aggregateId === sessionId && e.eventType === 'session.permission_requested').length
    const close = async () => { release(); await rt.dispose(); terminals.killAll(); db.close() }
    return { dir, db, runtime: rt, tools, sessionId, start, ask, gate, prompt, answer, asked, localAsks, close }
  }

  it('decides a routed run where the harness asks, and a session rule covers that command on that member only', async () => {
    const host = boot()
    await host.start()
    const first = host.gate('env-mac', 'bun run dev')
    const interaction = await host.prompt()
    expect(interaction).toMatchObject({ requestKind: 'terminal_command_confirm', allowAlwaysAllow: true })
    expect(interaction.input).toMatchObject({ action: 'run', command: 'bun run dev', host: 'env-mac' })
    host.answer(interaction.interactionId, 'allow', 'session')
    await expect(first).resolves.toEqual({ status: 'allowed' })

    // The same command on the same member: the session rule answers.
    await expect(host.gate('env-mac', 'bun run dev')).resolves.toEqual({ status: 'allowed' })
    expect(host.asked()).toBe(1)

    // On another member it asks again.
    const studio = host.gate('env-studio', 'bun run dev')
    const again = await host.prompt()
    host.answer(again.interactionId, 'deny')
    await expect(studio).resolves.toMatchObject({ status: 'rejected' })
    expect(host.asked()).toBe(2)

    // A rule for a member does not cover this host's own terminal.
    const local = host.tools.gate({ sessionId: host.sessionId, args: { action: 'run', command: 'bun run dev' }, signal: new AbortController().signal })
    const localPrompt = await host.prompt()
    host.answer(localPrompt.interactionId, 'deny')
    await expect(local).resolves.toMatchObject({ status: 'rejected' })
    await host.close()
  })

  it('keeps a project rule for the member, apart from this host\'s own rules', async () => {
    const host = boot()
    await host.start()
    const first = host.gate('env-mac', 'bun run dev')
    host.answer((await host.prompt()).interactionId, 'allow', 'project')
    await expect(first).resolves.toEqual({ status: 'allowed' })
    const rows = host.db.prepare('SELECT project_key FROM terminal_command_rules').all() as Array<{ project_key: string }>
    expect(rows).toHaveLength(1)
    expect(rows[0]!.project_key).not.toBe(host.dir)
    await expect(host.gate('env-mac', 'bun run dev')).resolves.toEqual({ status: 'allowed' })
    expect(host.asked()).toBe(1)
    await host.close()
  })

  it('answers the member asking back about a run the harness decided, without a second prompt', async () => {
    const host = boot()
    await host.start()
    await expect(host.ask('env-mac', 'bun run dev')).resolves.toEqual({ approved: true })
    expect(host.asked()).toBe(0)
    await host.close()
  })

  it('refuses a run the member asks back about when no project is open, since no gate decided it', async () => {
    const host = boot('claude', { noProject: true })
    await host.start()
    await expect(host.ask('env-mac', 'bun run dev')).resolves.toEqual({ approved: false })
    expect(host.asked()).toBe(0)
    await host.close()
  })

  it('asks when the member asks back about an attach, which the harness could not see', async () => {
    const host = boot()
    await host.start()
    const asked = host.ask('env-mac', 'vim', { action: 'attach' })
    const interaction = await host.prompt()
    expect(interaction.input).toMatchObject({ action: 'attach', command: 'vim', host: 'env-mac' })
    host.answer(interaction.interactionId, 'deny')
    await expect(asked).resolves.toEqual({ approved: false })
    await host.close()
  })

  it('asks when the member asks back about a run for a harness that asks no one first', async () => {
    const host = boot('cursor')
    await host.start()
    const asked = host.ask('env-mac', 'bun run dev')
    host.answer((await host.prompt()).interactionId, 'allow')
    await expect(asked).resolves.toEqual({ approved: true })
    expect(host.asked()).toBe(1)
    await host.close()
  })

  it('skips the attach prompt in a permission mode that skips this host\'s own terminal prompt', async () => {
    const host = boot()
    await host.start('acceptEdits')
    await expect(host.ask('env-mac', 'vim', { action: 'attach' })).resolves.toEqual({ approved: true })
    expect(host.asked()).toBe(0)
    await host.close()
  })

  it('keeps the plain confirmation for a member that sends only a question', async () => {
    const host = boot()
    await host.start('bypassPermissions')
    const asked = host.ask('env-mac', 'bun run dev', { structured: false })
    const interaction = await host.prompt()
    expect(interaction).toMatchObject({ requestKind: 'mesh_confirmation', allowAlwaysAllow: false })
    host.answer(interaction.interactionId, 'allow')
    await expect(asked).resolves.toEqual({ approved: true })
    await host.close()
  })
})

describe('terminal.tool: a desktop session\'s terminal call on this node', () => {
  /** This node in a mesh with a desktop member whose pairing bound to it, optionally granted Agent. */
  function nodeWithBoundDesktop(granted: boolean) {
    const { dir, ptys, terminals, db } = setup()
    const home = join(dir, 'node-home')
    createMesh(home, { name: 'node' })
    const desktop = generateEd25519KeyPair()
    addMeshMember(home, { key: desktop.fingerprint, publicKey: desktop.publicKeyRaw.toString('hex'), environmentId: 'env-desktop', name: 'desktop', kind: 'desktop' })
    if (granted) meshRpcPort(home).setGrants({ memberFingerprint: desktop.fingerprint, grants: [{ capability: 'agent' }] })
    const ctx = {
      client: { clientSessionId: 'paired-1', scopes: [...ALL_AUTH_SCOPES], devicePublicKeyFingerprint: 'device', devicePublicKeyPem: 'pem', meshFingerprint: desktop.fingerprint },
      terminals,
      mesh: meshRpcPort(home),
      hooks: { experimentalMeshEnabled: () => true },
      idempotency: { payloadHash: () => 'h', runExclusive: (_c: string, _m: string, _k: string, _h: string, execute: () => Promise<unknown>) => execute() },
    } as unknown as RpcContext
    let calls = 0
    const call = (payload: Record<string, unknown>) => dispatchRpc('terminal.tool', payload, { ...ctx, idempotencyKey: `call-${++calls}` })
    return { dir, ptys, terminals, db, ctx, call }
  }

  const run = { tool: 'terminal_tabs', sessionId: 'desktop-s1', args: { action: 'run', command: 'uname -s', yieldMs: 250, environmentId: 'env-node' } }

  it('returns the command to approve first, runs it once approved, and refuses a changed command', async () => {
    const { ptys, terminals, db, call } = nodeWithBoundDesktop(true)
    const first = await call(run)
    const approval = (first.result as { approval: { action: string; command: string; cwd: string } }).approval
    expect(approval).toMatchObject({ action: 'run', command: 'uname -s' })
    expect(ptys).toHaveLength(0)

    const changed = await call({ ...run, approved: { ...approval, command: 'rm -rf ~' } })
    expect((changed.result as { approval?: unknown }).approval).toBeDefined()
    expect(ptys).toHaveLength(0)

    const ran = await call({ ...run, approved: approval })
    const reply = (ran.result as { reply: { content: Array<{ text: string }> } }).reply
    expect(JSON.parse(reply.content[0]!.text).status).toBe('ok')
    expect(ptys[0]!.writes).toEqual(['uname -s\r'])
    terminals.killAll()
    db.close()
  })

  it('opens a run without cwd at this node\'s checkout of the session\'s repository, else in the home directory', async () => {
    const { dir, terminals, db, ctx, call } = nodeWithBoundDesktop(true)
    const checkout = join(dir, 'super-one')
    mkdirSync(checkout)
    const origin = 'git:' + 'git@github.com:WHQ25/super-one.git'
    ;(ctx as { projects?: unknown }).projects = {
      list: () => [
        { projectId: 'gone', path: join(dir, 'gone'), name: 'gone', missing: true, repoIdentity: origin },
        { projectId: 'p1', path: checkout, name: 'super-one', repoIdentity: origin },
      ],
    }
    // The desktop's checkout has an https origin; the repository is the same.
    const inRepo = { ...run, repoIdentity: 'git:https://github.com/WHQ25/super-one' }
    const approval = ((await call(inRepo)).result as { approval: { cwd: string } }).approval
    expect(approval.cwd).toBe(checkout)
    const ran = JSON.parse(((await call({ ...inRepo, approved: approval })).result as { reply: { content: Array<{ text: string }> } }).reply.content[0]!.text)
    expect(ran).toMatchObject({ status: 'ok', cwd: checkout })
    expect(terminals.list().find((t) => t.terminalId === ran.tab)?.cwd).toBe(checkout)

    const elsewhere = ((await call({ ...run, repoIdentity: 'git:https://github.com/WHQ25/other' })).result as { approval: { cwd: string } }).approval
    expect(elsewhere.cwd).toBe(homedir())
    terminals.killAll()
    db.close()
  })

  it('refuses a member this node has not granted Agent, and a pairing bound to no member', async () => {
    const { ptys, terminals, db, ctx, call } = nodeWithBoundDesktop(false)
    expect((await call(run)).error).toMatchObject({ code: 'forbidden', message: 'not granted: agent' })
    ;(ctx.client as { meshFingerprint?: string }).meshFingerprint = undefined
    expect((await call(run)).error).toMatchObject({ code: 'forbidden' })
    expect(ptys).toHaveLength(0)
    terminals.killAll()
    db.close()
  })
})
