import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { watchSessionCloses } from '../session/session-list-watch'

const electron = vi.hoisted(() => {
  const store = new Map<string, string>()
  let userData = ''
  return {
    store,
    get userData() {
      return userData
    },
    setUserData(p: string) {
      userData = p
    },
  }
})

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => {
      const id = `h-${electron.store.size}`
      electron.store.set(id, s)
      return Buffer.from(id)
    },
    decryptString: (buf: Buffer) => electron.store.get(buf.toString())!,
  },
  app: {
    getPath: () => electron.userData || mkdtempSync(join(tmpdir(), 'eh-ud-')),
    getVersion: () => '0.0.0-test',
  },
}))

import { startNodeRuntime, type NodeRuntime } from '../../../../../apps/cli/src/runtime'
import { EnvironmentHost, resetEnvironmentHostForTests } from './environment-host'
import { RemoteTerminalController } from './remote-terminal-controller'
import { remoteProjectKey } from '@superone/shared/remote-resource-key'
import { probeEndpointHealth } from './endpoint-probes'

const dirs: string[] = []
let sharedRuntime: NodeRuntime | null = null
let sharedNodeHome: string | null = null

afterEach(() => {
  resetEnvironmentHostForTests()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  electron.store.clear()
})

afterAll(async () => {
  if (sharedRuntime) {
    await sharedRuntime.stop().catch(() => {})
    sharedRuntime = null
  }
  if (sharedNodeHome) {
    rmSync(sharedNodeHome, { recursive: true, force: true })
    sharedNodeHome = null
  }
})

async function bootNode(): Promise<NodeRuntime> {
  if (sharedRuntime) return sharedRuntime
  sharedNodeHome = mkdtempSync(join(tmpdir(), 'eh-node-'))
  sharedRuntime = await startNodeRuntime({
    nodeHome: sharedNodeHome,
    bindHost: '127.0.0.1',
    bindPort: 0,
    simulatedHarness: true,
  })
  return sharedRuntime
}

describe('EnvironmentHost product path', () => {
  it('creates a remote Claude conversation with inherited settings and cwd before returning', async () => {
    const ud = mkdtempSync(join(tmpdir(), 'eh-inherit-'))
    const projectDir = mkdtempSync(join(tmpdir(), 'eh-project-'))
    electron.setUserData(ud)
    dirs.push(ud, projectDir)
    const rt = await bootNode()
    const host = new EnvironmentHost(ud)
    const { connectionId, descriptor } = await host.pairRemote({
      baseUrl: rt.server.url, pairingToken: rt.auth.createPairingToken().token, label: 'inherit',
    })
    const project = await host.getGateway(descriptor.environmentId)!.openProject(projectDir)
    const settings = { model: 'sonnet', effort: 'high', permissionMode: 'auto', sandboxMode: 'on', apiProviderId: 'account' }
    const created = await host.createSession(connectionId, {
      projectId: project.projectId, harnessId: 'claude', providerId: 'claude', cwd: projectDir, settings,
    })
    expect(await host.getSession(connectionId, created.sessionId)).toMatchObject({
      harnessId: 'claude', providerId: 'claude', cwd: projectDir, ...settings,
    })
    const closed = vi.fn()
    const stop = watchSessionCloses(closed)
    const client = (host.getGateway(descriptor.environmentId) as unknown as { client: { rpc: (method: string) => unknown } }).client
    const rpc = vi.spyOn(client, 'rpc')
    try {
      expect(host.getSyncZone(connectionId)).not.toBeNull()
      await host.removeSession(connectionId, created.sessionId)
      // One lease call then the remove: the node deletes the zone itself, so no artifact.delete round trip.
      expect(rpc.mock.calls.map(([method]) => method)).toEqual([expect.stringMatching(/^session\.(acquire|renew)Control$/), 'session.remove'])
      expect(closed).toHaveBeenCalledExactlyOnceWith({ environmentId: connectionId, sessionId: created.sessionId })
      expect(await host.getSession(connectionId, created.sessionId)).toBeNull()
    } finally { stop() }
    host.disconnect(connectionId)
  })

  it('constructs WorkspaceRouter and routes remote listDir without local FS', async () => {
    const ud = mkdtempSync(join(tmpdir(), 'eh-ud-'))
    electron.setUserData(ud)
    dirs.push(ud)

    const projectDir = mkdtempSync(join(tmpdir(), 'eh-proj-'))
    dirs.push(projectDir)
    writeFileSync(join(projectDir, 'a.txt'), 'via-host')

    const rt = await bootNode()

    const host = new EnvironmentHost(ud)
    expect(host.workspaceRouter).toBeTruthy()

    const pair = rt.auth.createPairingToken()
    const { descriptor } = await host.pairRemote({
      baseUrl: rt.server.url,
      pairingToken: pair.token,
      label: 'box',
    })

    const project = await host.getGateway(descriptor.environmentId)!.openProject(projectDir)
    const entries = await host.workspace().listDir({
      project: { environmentId: descriptor.environmentId, projectId: project.projectId },
      relativePath: '.',
    })
    expect(entries.some((e) => e.name === 'a.txt')).toBe(true)

    const connectionId = host.connections
      .listKnown()
      .find((known) => known.environmentId === descriptor.environmentId)!.connectionId
    // The node's terminal output is pushed on its topic stream, not polled.
    const output: string[] = []
    const terminals = new RemoteTerminalController({
      node: (id) => host.remoteTerminalNode(id),
      projectId: async () => project.projectId,
      onEvent: (event) => { if (event.type === 'terminal_output') output.push(event.data) },
    })
    const terminal = await terminals.create({ projectPath: remoteProjectKey(connectionId, projectDir), cols: 90, rows: 30 })
    await terminals.snapshot(terminal.terminalId)
    await terminals.write(terminal.terminalId, 'pwd\r', true)
    await vi.waitFor(() => expect(output.join('')).toContain(projectDir), { timeout: 10_000, interval: 25 })
    await terminals.resize(terminal.terminalId, 100, 40)
    await terminals.kill(terminal.terminalId)
    terminals.dispose()

    // Real health probe against live node
    const probe = await probeEndpointHealth(
      {
        endpointId: 'direct',
        kind: 'direct-wss',
        label: 'loopback',
        target: rt.server.url,
      },
      { baseUrlOverride: rt.server.url },
    )
    expect(probe.ok).toBe(true)
    expect(probe.environmentId).toBe(descriptor.environmentId)

    // Failover reconnect using same identity
    const re = await host.connectWithFailover(
      host.connections.listKnown().find((k) => k.environmentId === descriptor.environmentId)!
        .connectionId,
    )
    expect(re.environmentId).toBe(descriptor.environmentId)

    host.dispose()
  })

  it('sendSessionMessage does not re-emit prior turn after >1000 durable events', async () => {
    const ud = mkdtempSync(join(tmpdir(), 'eh-cursor-ud-'))
    electron.setUserData(ud)
    dirs.push(ud)

    const projectDir = mkdtempSync(join(tmpdir(), 'eh-cursor-proj-'))
    dirs.push(projectDir)
    writeFileSync(join(projectDir, 'a.txt'), 'x')

    const rt = await bootNode()

    const host = new EnvironmentHost(ud)
    const pair = rt.auth.createPairingToken()
    const { connectionId, descriptor } = await host.pairRemote({
      baseUrl: rt.server.url,
      pairingToken: pair.token,
      label: 'cursor',
    })

    const project = await host.getGateway(descriptor.environmentId)!.openProject(projectDir)
    const created = (await host.createSession(connectionId, {
      projectId: project.projectId,
      harnessId: 'codex',
      title: 'cursor-test',
    })) as { sessionId: string }

    // Pad the durable log past the listEvents page size (1000) with a distinctive
    // prior-turn delta. The buggy cursor takes only the first page's last sequence
    // and then re-maps everything after it on the next send.
    const PRIOR_MARKER = 'PRIOR_TURN_SHOULD_NOT_REPLAY'
    for (let i = 0; i < 1100; i++) {
      rt.events.appendSession({
        sessionId: created.sessionId,
        eventType: 'session.assistant_delta',
        payload: { blockId: 'prior-asst', delta: `${PRIOR_MARKER}-${i}` },
      })
    }

    const emitted: Array<{ type?: string; delta?: { type?: string; text?: string } }> = []
    host.setAgentEventSink((ev) => {
      emitted.push(ev as { type?: string; delta?: { type?: string; text?: string } })
    })

    await host.sendSessionMessage(connectionId, {
      sessionId: created.sessionId,
      text: 'second turn after long history',
      projectPath: `remote:${connectionId}:${projectDir}`,
      providerId: 'codex',
    })

    const replayed = emitted.filter(
      (e) =>
        e.type === 'content_delta' &&
        typeof e.delta?.text === 'string' &&
        e.delta.text.includes(PRIOR_MARKER),
    )
    expect(replayed).toEqual([])

    host.dispose()
  }, 60_000)
})

describe('EnvironmentHost local clone', () => {
  it('returns reused when the checkout already existed', async () => {
    const ud = mkdtempSync(join(tmpdir(), 'eh-clone-'))
    const projectDir = mkdtempSync(join(tmpdir(), 'eh-clone-proj-'))
    electron.setUserData(ud)
    dirs.push(ud, projectDir)
    const gitClone = await import('@superone/runtime/git/clone')
    const spy = vi.spyOn(gitClone, 'cloneRepository').mockResolvedValue({
      path: projectDir,
      name: 'app',
      reused: true,
    })
    try {
      const host = new EnvironmentHost(ud)
      const project = await host.cloneRepository('local', {
        remoteUrl: 'https://github.com/acme/app.git',
        parentPath: tmpdir(),
        ifExists: 'reuse-or-rename',
      })
      expect(project.path).toBe(projectDir)
      expect(project.reused).toBe(true)
      host.dispose()
    } finally {
      spy.mockRestore()
    }
  })

  it('inspectCloneDestination detects a same-origin registered project at a different path without repoIdentity', async () => {
    const ud = mkdtempSync(join(tmpdir(), 'eh-inspect-ud-'))
    const existingRepo = mkdtempSync(join(tmpdir(), 'eh-inspect-repo-'))
    const cloneParent = mkdtempSync(join(tmpdir(), 'eh-inspect-parent-'))
    electron.setUserData(ud)
    dirs.push(ud, existingRepo, cloneParent)

    const { execFileSync } = await import('node:child_process')
    execFileSync('git', ['init', '-q', existingRepo])
    execFileSync('git', ['-C', existingRepo, 'remote', 'add', 'origin', 'git@github.com:acme/app.git'])

    const host = new EnvironmentHost(ud)
    vi.spyOn(host, 'listProjects').mockResolvedValue([
      {
        projectId: 'p1',
        name: 'app',
        path: existingRepo,
      },
    ])
    try {
      const status = await host.inspectCloneDestination('local', {
        remoteUrl: 'https://github.com/acme/app.git',
        parentPath: cloneParent,
        directoryName: 'app',
      })
      expect(status).toBe('same-origin-registered')
    } finally {
      host.dispose()
    }
  })
})
