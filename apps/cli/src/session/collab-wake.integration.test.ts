/**
 * Collaboration mailbox peer wake + agents confirm (node SessionRuntime).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openNodeDatabase } from '../db/database'
import { EventLog } from './event-log'
import { ControlLeaseService } from './control-lease'
import { SessionRuntime } from './session-runtime'
import { HarnessManager } from './harness-manager'
import { ProviderStore } from '../provider/provider-store'
import { ProjectRegistry } from '../workspace/project-registry'
import { WorkspaceGitService } from '@superone/runtime/workspace/git-service'
import { CollaborationService } from './collaboration'
import { SESSION_DURABLE_EVENT } from '@superone/shared/environment'
import { URGENT_MAIL_INTERRUPTION } from '@superone/shared/session-interruption'

const dirs: string[] = []

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function boot() {
  const nodeHome = mkdtempSync(join(tmpdir(), 'collab-wake-'))
  dirs.push(nodeHome)
  const db = openNodeDatabase(join(nodeHome, 'state.sqlite'))
  const environmentId = 'env-wake'
  const events = new EventLog(db, environmentId)
  const leases = new ControlLeaseService(db)
  const turns: Array<{ sessionId: string; text: string }> = []
  const sessions = new SessionRuntime(
    db,
    events,
    leases,
    environmentId,
    async ({ session, text, onDelta }) => {
      turns.push({ sessionId: session.sessionId, text })
      onDelta('ok')
      return { finalText: 'ok' }
    },
  )
  const harnesses = new HarnessManager(db)
  // listProfiles only offers agents session.create would accept; without a
  // runnable catalog row there is nothing to launch.
  harnesses.enableSimulatedOverlay()
  const providers = new ProviderStore(db, join(nodeHome, 'secrets', 'provider.key'))
  const projects = new ProjectRegistry(db)
  const workspaceGit = new WorkspaceGitService(projects)
  const collab = new CollaborationService({
    db,
    events,
    environmentId,
    sessions,
    harnesses,
    providers,
    projects,
    workspaceGit,
    defaultLaunchPreapprovalEnabled: () => true,
  })
  return { sessions, collab, projects, turns, leases, environmentId }
}

describe('collab wake + agents confirm', () => {
  it('mailbox send wakes the peer with a sender-named task notification', async () => {
    const { collab, sessions, projects, turns } = boot()
    const projectDir = mkdtempSync(join(tmpdir(), 'collab-wake-proj-'))
    dirs.push(projectDir)
    writeFileSync(join(projectDir, 'f'), '1')
    const project = projects.open(projectDir)
    const parent = sessions.create({
      projectId: project.projectId,
      harnessId: 'claude',
      title: 'parent',
    })
    const req = await collab.request({
      parentSessionId: parent.sessionId,
      launches: [
        {
          agentId: 'claude',
          title: 'W - R',
          summary: 'Work.',
          config: { cwd: projectDir },
        },
      ],
    })
    if (req.status !== 'approved') throw new Error('expected approved')
    const started = await collab.start({ callerSessionId: parent.sessionId, launchId: req.launches[0].launchId, task: 'work' })
    turns.length = 0

    collab.send({
      sessionId: parent.sessionId,
      to: started.sessionId,
      content: '## hello peer',
    })

    // Best-effort wake is async; wait for turn runner.
    for (let i = 0; i < 50; i++) {
      if (turns.some((t) => t.sessionId === started.sessionId)) break
      await new Promise((r) => setTimeout(r, 20))
    }
    const wake = turns.find((t) => t.sessionId === started.sessionId)
    expect(wake).toBeTruthy()
    expect(wake!.text).toMatch(/^A collaboration mailbox message is ready\./)
    expect(wake!.text).toContain(parent.sessionId)
    expect(wake!.text).toMatch(/session_collab_retrieve/)
    // The inbox shows the message; the transcript keeps no bubble for the wake.
    expect(sessions.get(started.sessionId)!.transcript.some((b) => b.text.startsWith('A collaboration mailbox'))).toBe(false)
  })

  it('requireUserConfirm emits session_agents_confirm; accept creates grants', async () => {
    const { collab, sessions, projects, leases, environmentId } = boot()
    const projectDir = mkdtempSync(join(tmpdir(), 'collab-confirm-proj-'))
    dirs.push(projectDir)
    writeFileSync(join(projectDir, 'f'), '1')
    const project = projects.open(projectDir)
    const parent = sessions.create({
      projectId: project.projectId,
      harnessId: 'claude',
      title: 'parent',
      controllerClientSessionId: 'client-1',
    })
    const lease = leases.acquire({
      resource: { environmentId, sessionId: parent.sessionId },
      holderClientId: 'client-1',
      ttlMs: 60_000,
    })

    const pendingPromise = collab.request({
      parentSessionId: parent.sessionId,
      launches: [
        {
          agentId: 'claude',
          title: 'Rev - Reviewer',
          summary: 'Review.',
          config: { cwd: projectDir, effort: 'low' },
        },
      ],
      requireUserConfirm: true,
    })

    let interactionId = ''
    for (let i = 0; i < 50; i++) {
      const s = sessions.get(parent.sessionId)
      if (s?.pendingInteraction?.kind === 'session_agents_confirm') {
        interactionId = s.pendingInteraction.interactionId
        expect(s.pendingInteraction.sessionAgentsConfirm?.launches).toHaveLength(1)
        break
      }
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(interactionId).toBeTruthy()

    sessions.respondPermission({
      sessionId: parent.sessionId,
      interactionId,
      decision: 'allow',
      client: { clientSessionId: 'client-1' },
      leaseId: lease.leaseId,
      generation: lease.generation,
    })

    const result = await pendingPromise
    expect(result.status).toBe('approved')
    if (result.status !== 'approved') throw new Error('expected approved')
    expect(result.launches).toHaveLength(1)
    expect(result.launches[0]).toMatchObject({ mode: 'spawn', title: 'Rev - Reviewer', summary: 'Review.' })
    expect(result.launches[0]).not.toHaveProperty('credential')
    expect(sessions.get(parent.sessionId)?.pendingInteraction).toBeNull()
  })
})

describe('urgent collaboration mail', () => {
  /** Two linked sessions; the peer runs a long task until it is stopped or released. */
  async function linkedBusyPeer(peerHarness: string, opts: { rejectOnStop?: boolean } = {}) {
    const nodeHome = mkdtempSync(join(tmpdir(), 'collab-urgent-'))
    dirs.push(nodeHome)
    const db = openNodeDatabase(join(nodeHome, 'state.sqlite'))
    const events = new EventLog(db, 'env-urgent')
    const turns: Array<{ sessionId: string; text: string; aborted: () => boolean }> = []
    let release = () => {}
    const sessions = new SessionRuntime(db, events, new ControlLeaseService(db), 'env-urgent', async ({ session, text, signal }) => {
      turns.push({ sessionId: session.sessionId, text, aborted: () => signal.aborted })
      if (text === 'long task') {
        await new Promise<void>((resolve) => {
          release = resolve
          signal.addEventListener('abort', () => resolve(), { once: true })
        })
        if (signal.aborted && opts.rejectOnStop) throw new Error('aborted')
      }
      return { finalText: 'ok' }
    })
    const harnesses = new HarnessManager(db)
    harnesses.enableSimulatedOverlay()
    const projects = new ProjectRegistry(db)
    const collab = new CollaborationService({
      db, events, environmentId: 'env-urgent', sessions, harnesses,
      providers: new ProviderStore(db, join(nodeHome, 'secrets', 'provider.key')),
      projects, workspaceGit: new WorkspaceGitService(projects), defaultLaunchPreapprovalEnabled: () => true,
    })
    const projectDir = mkdtempSync(join(tmpdir(), 'collab-urgent-proj-'))
    dirs.push(projectDir)
    const project = projects.open(projectDir)
    const sender = sessions.create({ projectId: project.projectId, harnessId: 'claude', title: 'sender' })
    const peer = sessions.create({ projectId: project.projectId, harnessId: peerHarness, title: 'peer' })
    const req = await collab.request({ parentSessionId: sender.sessionId, launches: [{ mode: 'link', sessionId: peer.sessionId, summary: 'Coordinate' }] })
    if (req.status !== 'approved') throw new Error('expected approved')
    await collab.start({ callerSessionId: sender.sessionId, launchId: req.launches[0].launchId })
    await sessions.sendWithoutLease({ sessionId: peer.sessionId, text: 'long task' })
    await waitFor(() => sessions.get(peer.sessionId)?.status === 'streaming')
    const wakes = () => turns.filter((turn) => turn.sessionId === peer.sessionId && turn.text.startsWith('A collaboration mailbox message is ready.'))
    const longTask = () => turns.find((turn) => turn.text === 'long task')!
    return { collab, sessions, events, db, sender, peer, wakes, longTask, release: () => release() }
  }

  async function waitFor(check: () => boolean) {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 10))
    expect(check()).toBe(true)
  }

  it('steers urgent mail into a running Claude turn, while ordinary mail waits for the turn to end', async () => {
    const { collab, sessions, sender, peer, wakes, longTask, release } = await linkedBusyPeer('claude')
    collab.send({ sessionId: sender.sessionId, to: peer.sessionId, content: 'ordinary' })
    await new Promise((r) => setTimeout(r, 50))
    expect(wakes()).toHaveLength(0)

    collab.send({ sessionId: sender.sessionId, to: peer.sessionId, content: 'stop deploying', urgent: true })
    await waitFor(() => wakes().length === 1)
    expect(longTask().aborted()).toBe(false)
    expect(sessions.get(peer.sessionId)!.status).toBe('streaming')
    release()
    await waitFor(() => wakes().length === 2)
  })

  it('stops a running turn that cannot take input, then wakes the peer with the urgent mail', async () => {
    const { collab, sender, peer, wakes, longTask, db } = await linkedBusyPeer('opencode')
    collab.send({ sessionId: sender.sessionId, to: peer.sessionId, content: 'stop deploying', urgent: true })
    await waitFor(() => wakes().length === 1)
    expect(longTask().aborted()).toBe(true)
    const stop = db.prepare(`SELECT payload_json FROM environment_events WHERE aggregate_id = ? AND event_type = ?`)
      .get(peer.sessionId, SESSION_DURABLE_EVENT.turnInterrupted) as { payload_json: string }
    expect(JSON.parse(stop.payload_json).reason).toBe(URGENT_MAIL_INTERRUPTION)

    // The stop it made is not a human pause: later mail still wakes the peer.
    collab.send({ sessionId: sender.sessionId, to: peer.sessionId, content: 'and one more thing' })
    await waitFor(() => wakes().length === 2)
  })

  it('wakes the peer even when its stopped turn ends in an error', async () => {
    const { collab, sender, peer, wakes } = await linkedBusyPeer('opencode', { rejectOnStop: true })
    collab.send({ sessionId: sender.sessionId, to: peer.sessionId, content: 'stop deploying', urgent: true })
    await waitFor(() => wakes().length === 1)
    collab.send({ sessionId: sender.sessionId, to: peer.sessionId, content: 'and one more thing' })
    await waitFor(() => wakes().length === 2)
  })
})
